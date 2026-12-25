// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GossipService: the mesh gossip loop over the PeerTable primitive
 * (pure move out of `gossip.ts`; see that module for the singleton
 * factory, the option/summary types and the poll policy notes).
 */
import type { FederationPeerTrustConfig, } from "../config/schema";
import { getLogger, type Logger, } from "../logger";
import { type PeerEntry, PeerTable, } from "../transport/peer-table";
import type {
  GossipIngestSummary,
  GossipPollSummary,
  GossipServiceOptions,
} from "./gossip";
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
  private lastIngest: GossipIngestSummary | null = null;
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

  /** Enrolment ingest outcome of the last poll; null before the first poll. */
  get ingestSummary(): GossipIngestSummary | null {
    return this.lastIngest;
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
    let ingestStored = 0;
    let ingestDropped = 0;
    let ingestDroppedUnknownProject = 0;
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
          const summary = await this.ingestInstanceProjectEntries(
            advertisement.instanceId,
            advertisement.instanceProjects,
            { instanceProjectsTotal: advertisement.instanceProjectsTotal, },
          );

          ingestStored += summary.stored;
          ingestDropped += summary.dropped;
          ingestDroppedUnknownProject += summary.droppedUnknownProject ?? 0;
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

    // Retain the enrolment ingest outcome for operators (admin read model);
    // null before the ingest seam is wired. Polls where the seam returned
    // nothing (no ingestable advertisement) report zeroed counts.
    if (this.ingestInstanceProjectEntries) {
      this.lastIngest = { stored: ingestStored, dropped: ingestDropped, };
      if (ingestDroppedUnknownProject > 0) { this.lastIngest.droppedUnknownProject = ingestDroppedUnknownProject; }
    }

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

    const summary: GossipPollSummary = { tick, polled: known.length, alive, discovered, };
    if (ingestDroppedUnknownProject > 0) { summary.ingestDroppedUnknownProject = ingestDroppedUnknownProject; }
    return summary;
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
