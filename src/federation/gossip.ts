// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 300

// src/federation/gossip.ts — Mesh gossip loop over the PeerTable primitive.
//
// The PeerTable (src/transport/peer-table.ts) stores membership; this module
// drives it: each poll fetches every known peer's `/api/instance-state`
// advertisement, records heartbeats with per-poll sequence numbers (late or
// replayed responses for an older tick are rejected), and discovers new peers
// from advertised membership lists.
//
// Verdict policy (no self-reported identity is trusted):
// - Origins listed in `config.federation.peers` are explicit admin trust → `trusted`.
// - Config `seeds` and gossip-learned origins stay `pending` (liveness only).
// - Promotion of a `pending` peer to `trusted` requires an explicit config
//   entry today; signature-based promotion is future work (actor-key infra).

import { getAdvertisedBind, } from "../config/advertised-bind";
import type { FederationPeerTrustConfig, ServerConfig, } from "../config/schema";
import { getLogger, type Logger, } from "../logger";
import { type PeerEntry, PeerTable, } from "../transport/peer-table";
import {
  canonicalOrigin,
  fetchPeerAdvertisement,
  type InstanceAdvertisement,
  type PeerFetch,
} from "./peer-fetch";
import { createPeerPinVerifier, type PeerPinVerifier, type PinVerdict, } from "./spki-pin";

/** Lazy logger — resolved on first use (tests may never initialize one). */
const getLog = (): Logger => getLogger().child({ module: "federation.gossip", },);

/** Cap on membership entries accepted from one advertisement. */
const MAX_PAYLOAD_PEERS = 128;
/** Cap on total table size (bounds memory against hostile peer lists). */
const MAX_TABLE_SIZE = 1_024;

/** Result of one gossip poll across all known peers. */
export interface GossipPollSummary {
  /** Poll tick (monotonic per service). */
  tick: number;
  /** Peers contacted. */
  polled: number;
  /** Peers that answered 200 with a parseable body. */
  alive: number;
  /** New origins learned this poll. */
  discovered: number;
}

/** Options for constructing a GossipService. */
export interface GossipServiceOptions {
  /** Seed origins (pending trust). */
  seeds: string[];
  /** Explicitly trusted origins (from `config.federation.peers`). */
  trusted: string[];
  /** Per-origin TLS trust overrides, keyed by canonical origin. */
  trustByOrigin?: Record<string, FederationPeerTrustConfig | undefined>;
  /** This instance's own origin (never gossiped back to itself). */
  selfOrigin: string;
  /** Heartbeat TTL in ms. */
  ttl?: number;
  /** Cap on membership entries accepted per advertisement (tests). */
  maxPayloadPeers?: number;
  /** Cap on total table size (tests). */
  maxTableSize?: number;
  /** Monotonic clock (injectable for tests). */
  now?: () => number;
  /** Fetch seam (injectable for tests). */
  fetchImpl?: PeerFetch;
  /** Pin-verdict seam (injectable for tests); default: cached node:tls SPKI pre-flight. */
  pinVerify?: PeerPinVerifier;
  /** Ingest seam for gossiped instance_projects enrolments (sender-bound). */
  ingestInstanceProjectEntries?: (
    senderInstanceId: unknown,
    entries: unknown,
    opts?: { instanceProjectsTotal?: unknown },
  ) => Promise<void>;
  /** Best-effort stale-enrolment prune seam, run at poll end; never fails the poll. */
  pruneStaleInstanceProjects?: () => Promise<number>;
}

/**
 * Canonicalize a raw trust-override map. Config origins may be
 * non-canonical (upper-case host, explicit default port) while table
 * origins are canonical — key mismatch would silently bypass trust
 * overrides, so keys are canonicalized at the seam; unusable keys drop.
 * @param raw Raw trust overrides keyed by configured origin
 * @returns Trust overrides keyed by canonical origin
 */
function canonicalTrustMap(
  raw: Record<string, FederationPeerTrustConfig | undefined> | undefined,
): Record<string, FederationPeerTrustConfig | undefined> {
  const out: Record<string, FederationPeerTrustConfig | undefined> = {};
  for (const [origin, trust,] of Object.entries(raw ?? {},)) {
    const canonical = canonicalOrigin(origin,);
    if (canonical !== null) { out[canonical] = trust; }
  }

  return out;
}

/** Mesh gossip driver: polls advertisements, feeds the peer table. */
export class GossipService {
  private readonly table: PeerTable;
  private trustByOrigin: Record<string, FederationPeerTrustConfig | undefined>;
  private selfOrigin: string;
  private readonly fetchImpl: PeerFetch;
  private readonly maxPayloadPeers: number;
  private readonly maxTableSize: number;
  private readonly pinVerify: PeerPinVerifier;
  private ingestInstanceProjectEntries: GossipServiceOptions["ingestInstanceProjectEntries"];
  private pruneStaleInstanceProjects?: GossipServiceOptions["pruneStaleInstanceProjects"];
  private tick = 0;

  /** @param opts */
  constructor(opts: GossipServiceOptions,) {
    this.table = new PeerTable({
      seeds: opts.seeds.flatMap((s,) => {
        const origin = canonicalOrigin(s,);
        return origin === null ? [] : [origin,];
      },),
      ttl: opts.ttl,
      now: opts.now,
    },);

    for (const origin of opts.trusted) {
      const canonical = canonicalOrigin(origin,);
      if (canonical !== null) { this.table.trustPeer(canonical,); }
    }

    this.trustByOrigin = canonicalTrustMap(opts.trustByOrigin,);

    this.selfOrigin = opts.selfOrigin;
    this.maxPayloadPeers = opts.maxPayloadPeers ?? MAX_PAYLOAD_PEERS;
    this.maxTableSize = opts.maxTableSize ?? MAX_TABLE_SIZE;
    this.fetchImpl = opts.fetchImpl ?? fetchPeerAdvertisement;
    this.pinVerify = opts.pinVerify ?? createPeerPinVerifier({ ttlMs: opts.ttl, },);
    this.ingestInstanceProjectEntries = opts.ingestInstanceProjectEntries;
    this.pruneStaleInstanceProjects = opts.pruneStaleInstanceProjects;
  }

  /**
   * Refresh the self origin when a later getGossipService call carries the
   * origin resolved after the listeners bound (ephemeral-port boots): the
   * singleton is constructed once, often before the advertised bind opens.
   * @param selfOrigin
   */
  updateSelfOrigin(selfOrigin: string,): void {
    if (this.selfOrigin !== selfOrigin) { this.selfOrigin = selfOrigin; }
  }

  /** Refresh the enrolment ingest seam (singleton hot-reload path). */
  updateInstanceProjectIngest(
    ingestInstanceProjectEntries: NonNullable<GossipServiceOptions["ingestInstanceProjectEntries"]>,
  ): void {
    this.ingestInstanceProjectEntries = ingestInstanceProjectEntries;
  }

  /** Refresh the stale-enrolment prune seam (singleton hot-reload path). */
  updateInstanceProjectPrune(
    pruneStaleInstanceProjects: NonNullable<GossipServiceOptions["pruneStaleInstanceProjects"]>,
  ): void {
    this.pruneStaleInstanceProjects = pruneStaleInstanceProjects;
  }

  /**
   * Reconcile config-derived membership after a hot reload: newly added
   * seeds are discovered, newly trusted origins promoted, and the TLS
   * trust-override map is replaced wholesale (so removed pins stop
   * applying immediately).
   *
   * ponytail: removed seeds/trusted origins leave their table rows until
   * the TTL sweep evicts them — PeerTable has no remove; the hot-reload
   * case that matters (additions) applies on the next poll.
   * @param opts Fresh config-derived seeds/trusted/trust overrides
   */
  updateConfig(opts: Pick<GossipServiceOptions, "seeds" | "trusted" | "trustByOrigin">,): void {
    for (const seed of opts.seeds) {
      const origin = canonicalOrigin(seed,);
      if (origin !== null) { this.table.discoverPeer(origin,); }
    }

    for (const origin of opts.trusted) {
      const canonical = canonicalOrigin(origin,);
      if (canonical !== null) { this.table.trustPeer(canonical,); }
    }

    this.trustByOrigin = canonicalTrustMap(opts.trustByOrigin,);
  }

  /** Start the table eviction sweep. Idempotent. */
  /**
   * @returns {void}
   */
  start(): void {
    this.table.start();
  }

  /** Stop the table eviction sweep. Idempotent. */
  /**
   * @returns {void}
   */
  stop(): void {
    this.table.stop();
  }

  /** Current poll tick (monotonic). */
  get currentTick(): number {
    return this.tick;
  }

  /** Canonical origins of all known peers (for instance-state exposure). */
  /**
   * @returns {string[]}
   */
  origins(): string[] {
    return this.table.listPeers().map((p,) => p.origin);
  }

  /**
   * Get a peer entry by canonical origin.
   * @param origin
   * @returns a copy of the peer entry, or `undefined` when the origin is not known
   */
  getPeer(origin: string,): PeerEntry | undefined {
    return this.table.getPeer(origin,);
  }

  /**
   * One gossip round: fetch every known peer's advertisement, record
   * heartbeats keyed by this poll's tick, and discover advertised peers.
   * Per-peer misses never abort the round — they just go stale.
   * @returns Per-poll summary.
   */
  async pollOnce(): Promise<GossipPollSummary> {
    this.tick += 1;
    const tick = this.tick;
    const known = this.table.listPeers();
    let alive = 0;
    let discovered = 0;
    // allSettled: a throwing custom fetchImpl still resolves the round
    // (the default seam never throws, but injected ones may).
    await Promise.allSettled(known.map(async (peer,) => {
      const verdict = await this.pinVerdict(peer,);
      if (verdict !== "matched") {
        // An inconclusive probe says nothing about the peer's health: keep it
        // in the mesh and re-probe it next round. A rejected pin is left to go
        // stale so the sweep evicts it.
        if (verdict === "unreachable") { this.table.retain(peer.origin,); }
        return;
      }

      let body: unknown = null;
      let ok = false;
      try {
        const res = await this.fetchImpl(
          `${peer.origin}/api/instance-state`,
          this.trustByOrigin[peer.origin],
        );

        body = res.body;
        ok = res.ok;
      } catch {
        return;
      }

      if (!ok) { return; }
      if (!this.table.recordHeartbeat(peer.origin, tick,)) { return; }
      alive += 1;
      const advertisement = body as InstanceAdvertisement | null;
      if (
        this.ingestInstanceProjectEntries &&
        (advertisement?.instanceProjects !== undefined || advertisement?.instanceProjectsTotal !== undefined)
      ) {
        try {
          await this.ingestInstanceProjectEntries(
            advertisement.instanceId,
            advertisement.instanceProjects,
            { instanceProjectsTotal: advertisement.instanceProjectsTotal, },
          );
        } catch (error) {
          getLog().warn("gossip instance-project ingest failed", {
            origin: peer.origin,
            error: String(error,),
          },);
        }
      }

      const advertised = advertisement?.peers;
      if (!Array.isArray(advertised,)) { return; }
      for (const raw of advertised.slice(0, this.maxPayloadPeers,)) {
        const origin = canonicalOrigin(raw,);
        if (origin === null || origin === this.selfOrigin) { continue; }
        if (this.table.getPeer(origin,) !== undefined) { continue; }
        if (this.table.size >= this.maxTableSize) { break; }
        this.table.discoverPeer(origin,);
        discovered += 1;
      }
    },),);

    this.table.sweep();

    // Best-effort orphan prune for enrolments under dead instanceIds --
    // unreachable by the revocation sweep. Never fails the poll
    // (mirrors the ingest-seam isolation above).
    if (this.pruneStaleInstanceProjects) {
      try {
        const deleted = await this.pruneStaleInstanceProjects();
        if (deleted > 0) {
          getLog().warn("gossip stale instance-project prune deleted rows", { deleted, },);
        }
      } catch (error) {
        getLog().warn("gossip stale instance-project prune failed", {
          error: String(error,),
        },);
      }
    }

    return { tick, polled: known.length, alive, discovered, };
  }

  /**
   * Pre-fetch SPKI pin gate. Peers without configured pins pass. A rejected
   * pin (the peer's key does not match) is a security signal: the fetch is
   * skipped — no heartbeat, so the peer goes stale and the sweep evicts it
   * after the TTL (never a plaintext downgrade). A probe that could not be
   * completed is inconclusive: the fetch is skipped as well, but the peer is
   * kept and re-probed, because a transient failure is no evidence that the
   * peer is dead. Spec log event: `peer.tls.failure`.
   * @param peer
   * @returns The pin verdict for this peer.
   */
  private async pinVerdict(peer: PeerEntry,): Promise<PinVerdict> {
    const trust = this.trustByOrigin[peer.origin];
    if (trust?.spkiPins === undefined || trust.spkiPins.length === 0) { return "matched"; }
    const verdict = await this.pinVerify(peer.origin, trust.spkiPins,);
    if (verdict === "matched") { return "matched"; }
    getLog().warn("peer.tls.failure", {
      origin: peer.origin,
      reason: verdict === "mismatched" ? "spki-pin-mismatch" : "spki-probe-unreachable",
    },);

    return verdict;
  }
}

/**
 * Public origin of this instance (proxy-aware). An explicitly configured
 * `server.publicOrigin` always wins. Otherwise the ports the server actually
 * bound (see `setAdvertisedBind`) are preferred over the configured
 * defaults, so ephemeral binds advertise their real port: HTTPS uses the
 * HTTPS listener port (`server.httpsPort` when configured), never the HTTP
 * port. Without runtime bind info the config values are the last resort.
 * @param server
 * @returns {string}
 */
export function publicOriginOf(server: ServerConfig,): string {
  if (server.publicOrigin !== undefined) { return server.publicOrigin; }
  const bind = getAdvertisedBind();
  const httpsPort = bind?.httpsPort ??
    (server.httpsPort !== undefined && server.httpsPort !== 0 ? server.httpsPort : server.port);

  return server.tls?.cert
    ? `https://${server.host}:${httpsPort}`
    : `http://${server.host}:${bind?.httpPort ?? server.port}`;
}

let singleton: GossipService | null = null;

/**
 * Process-wide gossip service, created from federation config on first use.
 * @param seeds
 * @param trusted
 * @param trustByOrigin
 * @param selfOrigin
 * @param ttl
 * @param opts
 * @param opts.seeds
 * @param opts.trusted
 * @param opts.trustByOrigin
 * @param opts.selfOrigin
 * @param opts.ttl
 * @returns {GossipService}
 */
export function getGossipService(opts: {
  seeds: string[];
  trusted: string[];
  trustByOrigin: Record<string, FederationPeerTrustConfig | undefined>;
  selfOrigin: string;
  ttl?: number;
  ingestInstanceProjectEntries?: (
    senderInstanceId: unknown,
    entries: unknown,
    opts?: { instanceProjectsTotal?: unknown },
  ) => Promise<void>;
  pruneStaleInstanceProjects?: () => Promise<number>;
},): GossipService {
  singleton ??= new GossipService(opts,);
  singleton.updateSelfOrigin(opts.selfOrigin,);
  singleton.updateConfig(opts,);
  if (opts.ingestInstanceProjectEntries) {
    singleton.updateInstanceProjectIngest(opts.ingestInstanceProjectEntries,);
  }

  if (opts.pruneStaleInstanceProjects) {
    singleton.updateInstanceProjectPrune(opts.pruneStaleInstanceProjects,);
  }

  return singleton;
}

/**
 * Canonical origins of known peers, or [] when the service never started.
 * @returns {string[]}
 */
export function getGossipOrigins(): string[] {
  return singleton?.origins() ?? [];
}

/**
 * Drop the process-wide service (tests only).
 * @returns {void}
 */
export function resetGossipService(): void {
  singleton?.stop();
  singleton = null;
}
