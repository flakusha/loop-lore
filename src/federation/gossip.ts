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
import { GossipService, } from "./gossip-service";
import type { PeerFetch, } from "./peer-fetch";
import type { PeerPinVerifier, } from "./spki-pin";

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
  /** Gossiped enrolments dropped this poll for unknown projects; present only when > 0. */
  ingestDroppedUnknownProject?: number;
}

/** Enrolment ingest outcome retained from the last poll (operator-facing). */
export interface GossipIngestSummary {
  /** Entries stored this poll. */
  stored: number;
  /** Entries dropped this poll (unknown projects, malformed, over cap). */
  dropped: number;
  /** Entries dropped because their project is absent from the local registry; present only when > 0. */
  droppedUnknownProject?: number;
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
  ) => Promise<GossipIngestSummary>;
  /** Best-effort stale-enrolment prune seam, run at poll end; never fails the poll. */
  pruneStaleInstanceProjects?: () => Promise<number>;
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
  ) => Promise<GossipIngestSummary>;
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
 * Enrolment ingest outcome of the last gossip poll, or null when the service
 * never started (mirrors `getGossipOrigins`).
 * @returns {GossipIngestSummary | null}
 */
export function getGossipIngestSummary(): GossipIngestSummary | null {
  return singleton?.ingestSummary ?? null;
}

/**
 * Drop the process-wide service (tests only).
 * @returns {void}
 */
export function resetGossipService(): void {
  singleton?.stop();
  singleton = null;
}
