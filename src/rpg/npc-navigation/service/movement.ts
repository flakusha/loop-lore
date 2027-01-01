// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NPC movement commands — set pattern and move to a location
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db";
import { LocationEdgeError, } from "../../../locations/edge-core";
import { assertReachableHop, } from "../../../locations/hop-validation";
import { getRpgLog, } from "../../shared/rpg-service-utils";
import {
  getMovementState,
  updateMovementState,
} from "./state";
import type { MovementResult, } from "./types";
import { MovementPattern, } from "./types";

/** */
function getLog() {
  return getRpgLog("npc-navigation",);
}

/**
 * Set NPC movement pattern
 * @param db
 * @param actorId
 * @param worldId
 * @param pattern
 * @param config
 * @param config.patrolRoute
 * @param config.wanderRadius
 * @param config.followTargetId
 * @param config.speed
 * @returns {Promise<void>}
 */
export async function setMovementPattern(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  pattern: MovementPattern,
  config?: {
    patrolRoute?: string[];
    wanderRadius?: number;
    followTargetId?: string;
    speed?: number;
  },
): Promise<void> {
  await updateMovementState(db, actorId, worldId, {
    movementPattern: pattern,
    patrolRoute: config?.patrolRoute ?? [],
    wanderRadius: config?.wanderRadius ?? 1,
    followTargetId: config?.followTargetId ?? null,
    speed: config?.speed ?? 1,
  },);

  getLog().info("NPC movement pattern set", { actorId, worldId, pattern, },);
}

/**
 * Move NPC to a specific location
 * @param db
 * @param actorId
 * @param worldId
 * @param targetLocationId
 * @returns {Promise<MovementResult>}
 */
export async function moveToLocation(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  targetLocationId: string,
): Promise<MovementResult> {
  const state = await getMovementState(db, actorId, worldId,);
  if (!state) {
    return {
      success: false,
      actorId,
      fromLocationId: null,
      toLocationId: targetLocationId,
      pattern: MovementPattern.Stationary,
      errors: ["NPC state not found",],
    };
  }

  const fromLocationId = state.currentLocationId;

  // Same-world + adjacency, matching the player edge-hop. A destination in
  // another world, or one no edge/stored connection reaches, is refused with
  // a structured error instead of a silent no-op.
  try {
    await assertReachableHop(db, {
      worldId,
      fromId: fromLocationId,
      toId: targetLocationId,
      actorId,
      bypassDiscovery: false,
    },);
  } catch (error) {
    if (!(error instanceof LocationEdgeError)) { throw error; }

    getLog().warn("NPC move rejected", {
      actorId,
      worldId,
      from: fromLocationId,
      to: targetLocationId,
      code: error.code,
    },);

    return {
      success: false,
      actorId,
      fromLocationId,
      toLocationId: targetLocationId,
      pattern: state.movementPattern,
      errors: [`${error.code}: ${error.message}`,],
    };
  }

  // Update location
  // ponytail: clock is not pinned here. `moveToLocation` is reached
  // only from the HTTP route (an explicit user command), never from
  // processMovementTick, so it cannot affect tick reproducibility.
  // Thread a nowMs through the route body if that ever changes.
  await updateMovementState(db, actorId, worldId, {
    currentLocationId: targetLocationId,
    lastMovedAt: new Date().toISOString(),
  },);

  getLog().info("NPC moved", { actorId, from: fromLocationId, to: targetLocationId, },);

  return {
    success: true,
    actorId,
    fromLocationId,
    toLocationId: targetLocationId,
    pattern: state.movementPattern,
    errors: [],
  };
}
