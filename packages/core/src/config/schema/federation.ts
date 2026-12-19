// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema/federation.ts — Federation/mesh interconnect config types

import { type PeerWorkloadClass, } from "../../../../../src/db/enums-federation";

/** Per-peer trust override consumed by the TLS peer-trust ticket. */
export interface FederationPeerTrustConfig {
  /** PEM CA bundle(s) to trust for this peer (overrides system store). */
  caBundle?: string;
  /** Base64 SPKI pin(s); the peer leaf cert must match one. */
  spkiPins?: string[];
}

/** A configured peer endpoint for federation interconnect. */
export interface FederationPeerConfig {
  /** Peer origin URL (scheme + host[:port]). */
  origin: string;
  /**
   * Name of the environment variable holding this peer's shared workload
   * token. At boot the token is read from that variable and stored
   * encrypted under `byoKey.encryptionKey` (never logged, never written
   * back to config). Misconfigured values (unset var, no encryption key)
   * degrade to a tokenless mesh-trust row with a warning — they never
   * fail boot. An already-stored token is never overwritten at boot.
   */
  sharedTokenEnv?: string;
  /** Optional trust overrides for this peer. */
  trust?: FederationPeerTrustConfig;
}
/** Where pushed content is duplicated. */
export type DuplicationMode = "trusted" | "listed" | "none";

/** Per-world duplication override (same semantics as the top-level policy). */
export interface WorldDuplicationPolicy {
  /** `trusted`: all trusted peers; `listed`: only `peers`; `none`: no copies. */
  mode: DuplicationMode;
  /** Candidate origins for `listed` mode. Default empty. */
  peers: string[];
}

/** Duplication policy for pushed mesh content. */
export interface DuplicationPolicy extends WorldDuplicationPolicy {
  /**
   * Per-world overrides keyed by world id. A push carrying a world id uses
   * its entry when present, otherwise the top-level policy. Default empty.
   */
  worlds?: Record<string, WorldDuplicationPolicy>;
}

/** Workload classes this instance accepts from federation peers. */
export interface WorkloadOffloadConfig {
  /** Declared workload classes published in the instance-state advertisement. */
  classes: PeerWorkloadClass[];
}
/** Federation/mesh interconnect config. All opt-in; disabled by default. */
export interface FederationConfig {
  /** Enable federation/mesh interconnect. Default false. */
  enabled: boolean;
  /**
   * `instance` (default) runs the local workload executor; `relay` keeps
   * advertisement, gossip, registry and admin but declares no workload
   * classes and mounts no local executor. Multi-hop forwarding is NOT part
   * of this role.
   */
  nodeRole?: "instance" | "relay";
  /** Peer origins to bootstrap discovery from. Default empty. */
  seeds: string[];
  /** Per-peer endpoint + trust overrides. Default empty. */
  peers: FederationPeerConfig[];
  /** Mesh content PSK for envelope seal/open. Env-only: MESH_PSK. Default "". */
  meshPsk: string;
  /** Duplication policy for pushed content. Default `{ mode: "trusted", peers: [] }`. */
  duplication: DuplicationPolicy;
  /**
   * Workload offload: the classes this instance DECLARES it accepts and
   * publishes as `capabilities` in `/api/instance-state`. Absent = declares
   * nothing, which keeps the advertisement `[]`. A peer class is only ever
   * selected when it is both declared here and advertised by the peer.
   */
  workloadOffload?: WorkloadOffloadConfig;
}
