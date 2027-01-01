// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Destination validation shared by every server-side actor hop: the player
 * edge-hop (`EdgeTravelService.travel`), NPC `moveToLocation` and
 * `POST /actors/:actorId/position`
 * (TASK-validate-npc-movetolocation-and-actor-position-sets-same-wor).
 *
 * Semantics mirror the player edge-hop:
 *  - the destination must exist inside the claimed world;
 *  - an origin that differs from the destination needs an existing hop: a
 *    `location_edges` row from -> to (optionally narrowed to one mode), or —
 *    for the mode-less callers — the origin's write-validated
 *    `locations.connections` blob, which is the adjacency the NPC movement
 *    tick already walks (`npc-navigation/service/pathfinding.ts`);
 *  - a discovery-gated edge needs both endpoints latched unless the caller
 *    bypasses (world owner / platform admin), exactly as `travel()` does.
 *    Bypass never skips the same-world or adjacency check.
 *
 * Placement is not a hop: an actor with no current location, or a re-set of
 * the location it already stands on, is only same-world checked.
 * ponytail: the placement carve-out keeps first placement — the only way an
 * actor gets an initial position through these paths — working. Closing it
 * needs a dedicated placement route, since `PUT /npc-navigation/.../state`
 * already writes `location_id` unvalidated.
 */
import { type Kysely, } from "kysely";
import type { LocationEdgeMode as LocationEdgeModeType, } from "../db/enums-story/world";
import type { DB, } from "../db/schema";
import { safeJsonParse, } from "../utils";
import { LocationEdgeError, } from "./edge-core";
import type { EdgeRow, } from "./edge-graph";

/** One hop to validate. */
export interface HopCheck {
  /** World the hop is claimed to happen in. */
  worldId: string;
  /** Origin location; null when the actor has never been placed. */
  fromId: string | null;
  /** Destination location. */
  toId: string;
  /** Traveling actor — owns the discovery latch. */
  actorId: string;
  /** Narrow the edge lookup to one travel mode; omitted accepts any edge. */
  mode?: LocationEdgeModeType;
  /** World owner / platform admin — skips the discovery latch only. */
  bypassDiscovery: boolean;
}

/**
 * @param database Kysely handle
 * @param hop the hop to validate
 * @returns {Promise<EdgeRow | undefined>} the edge traversed, or undefined
 *   when the hop is a placement, a same-position re-set, or a hop over the
 *   origin's stored connections
 * @throws {LocationEdgeError} "not-found" (unknown location / no edge),
 *   "cross-world" (an endpoint lives in another world) or
 *   "not-yet-discovered" (gated edge, latch missing)
 */
export async function assertReachableHop(
  database: Kysely<DB>,
  hop: HopCheck,
): Promise<EdgeRow | undefined> {
  const { worldId, fromId, toId, actorId, mode, bypassDiscovery, } = hop;
  const isHop = fromId !== null && fromId !== toId;

  const rows = await database
    .selectFrom("locations",)
    .select(["id", "world_id", "connections",],)
    .where("id", "in", isHop ? [fromId, toId,] : [toId,],)
    .execute();

  const to = rows.find((row,) => row.id === toId);
  if (!to) {
    throw new LocationEdgeError("not-found", "Location not found",);
  }

  if (to.world_id !== worldId) {
    throw new LocationEdgeError("cross-world", "Destination must live in the same world",);
  }

  if (!isHop) { return undefined; }

  const from = rows.find((row,) => row.id === fromId);
  if (!from) {
    throw new LocationEdgeError("not-found", "Location not found",);
  }

  if (from.world_id !== worldId) {
    throw new LocationEdgeError("cross-world", "Origin must live in the same world",);
  }

  const matching = database
    .selectFrom("location_edges",)
    .selectAll()
    .where("from_id", "=", fromId,)
    .where("to_id", "=", toId,)
    .where("world_id", "=", worldId,);

  const edges = mode
    ? await matching.where("mode", "=", mode,).execute()
    : await matching.execute();

  if (edges.length === 0) {
    if (mode) {
      throw new LocationEdgeError("not-found", "No such edge for the requested travel",);
    }

    const blob = safeJsonParse<string[]>(from.connections,);
    if (blob.ok && Array.isArray(blob.value,) && blob.value.includes(toId,)) {
      return undefined;
    }

    throw new LocationEdgeError("not-found", "No edge connects these locations",);
  }

  if (!bypassDiscovery && edges.every((edge,) => edge.requires_discovery === 1)) {
    const latched = await database
      .selectFrom("location_discovery",)
      .select("location_id",)
      .where("world_id", "=", worldId,)
      .where("actor_id", "=", actorId,)
      .where("discovered", "=", 1,)
      .where("location_id", "in", [fromId, toId,],)
      .execute();

    if (latched.length !== 2) {
      throw new LocationEdgeError("not-yet-discovered", "not-yet-discovered",);
    }
  }

  return edges[0];
}
