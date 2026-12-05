// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/federation/peer-capabilities.ts — DECLARED vs OBSERVED workload classes.
//
// Declared: what this instance is configured to accept, plus `relay` for a
// routing-only node (`config.federation.nodeRole`) — published as
// `/api/instance-state` `capabilities`. A relay advertises the classes it may
// forward, but never executes one locally.
// Observed: what a peer advertised, normalized into `mesh_peers.capabilities`
// by `touchPeer`. Unknown strings are dropped and logged, never persisted and
// never reflected back out. Routing intersects the two (later slice).

import { type Config, } from "../config/schema";
import {
  PEER_WORKLOAD_CLASSES,
  type PeerNodeRole,
  PeerWorkloadClass,
} from "../db/enums";
import { getChildLogger, } from "../logger";

/**
 * Whether this node is federation-routing only. Relay nodes advertise,
 * persist peers and forward workloads, but never execute one locally.
 * @param config Loaded config
 * @returns true for `federation.nodeRole === "relay"`
 */
export function isRelayNode(config: Config,): boolean {
  return config.federation?.nodeRole === "relay";
}

/** Narrow an arbitrary wire value to a member of the closed class enum. */
export function isPeerWorkloadClass(value: unknown,): value is PeerWorkloadClass {
  return typeof value === "string" && (PEER_WORKLOAD_CLASSES as readonly string[]).includes(value,);
}

/**
 * Workload classes this instance declares it accepts, deduplicated in the
 * configured order. An instance with no `workloadOffload` section declares
 * nothing, which keeps the wire shape `[]`.
 * @param config
 * @returns {PeerWorkloadClass[]}
 */
export function declaredWorkloadClasses(config: Config,): PeerWorkloadClass[] {
  if (isRelayNode(config,)) { return []; }

  const configured = config.federation.workloadOffload?.classes;
  const seen = new Set<PeerWorkloadClass>();
  if (isRelayNode(config,)) { seen.add(PeerWorkloadClass.Relay,); }

  if (Array.isArray(configured,)) {
    for (const entry of configured) {
      if (isPeerWorkloadClass(entry,) && entry !== PeerWorkloadClass.Relay) { seen.add(entry,); }
    }
  }

  return [...seen,];
}

/**
 * Narrow an advertised node role. Unknown values read as `instance`: a peer
 * cannot promote itself to relay by labeling its advertisement.
 * @param raw Advertised role.
 * @returns The persisted role.
 */
export function parseNodeRole(raw: unknown,): PeerNodeRole {
  return raw === "relay" ? "relay" : "instance";
}

/**
 * Normalize an inbound advertisement's `capabilities` into known classes.
 * Non-arrays and unknown members are dropped (with a warning) rather than
 * persisted, so a peer cannot inject arbitrary strings into the registry.
 * @param raw
 * @returns {PeerWorkloadClass[]}
 */
export function parseAdvertisedClasses(raw: unknown,): PeerWorkloadClass[] {
  if (!Array.isArray(raw,)) { return []; }
  const kept: PeerWorkloadClass[] = [];
  for (const entry of raw) {
    if (isPeerWorkloadClass(entry,)) {
      if (!kept.includes(entry,)) { kept.push(entry,); }
      continue;
    }

    getChildLogger("federation/peer-capabilities",)?.warn(
      "peer advertisement carries an unknown workload class — dropped",
      { entry: typeof entry === "string" ? entry : typeof entry, },
    );
  }

  return kept;
}
