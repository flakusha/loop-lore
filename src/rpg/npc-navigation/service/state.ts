// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db";
import { jsonParseOr, jsonStringifyOr, } from "../../../utils";
import { toDate, } from "../../../utils/date";
import { MovementPattern, } from "./types";
import type { NpcMovementState, } from "./types";

/**
 * Parse schedule JSON from npc_states
 * @param raw
 * @returns {Record<string, unknown>}
 */
export function parseSchedule(raw: string | null,): Record<string, unknown> {
  if (!raw) { return {}; }
  return jsonParseOr(raw, {},);
}

/**
 * Get NPC movement state from npc_states table
 * @param db
 * @param actorId
 * @param worldId
 * @returns {Promise<NpcMovementState | null>}
 */
export async function getMovementState(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
): Promise<NpcMovementState | null> {
  const state = await db
    .selectFrom("npc_states",)
    .where("actor_id", "=", actorId,)
    .where("world_id", "=", worldId,)
    .select(["actor_id", "world_id", "location_id", "schedule",],)
    .executeTakeFirst();

  if (!state) { return null; }

  const schedule = parseSchedule(state.schedule,);

  return {
    actorId: state.actor_id,
    worldId: state.world_id,
    currentLocationId: state.location_id,
    targetLocationId: (schedule.targetLocationId as string) ?? null,
    movementPattern: (schedule.movementPattern as MovementPattern) ?? MovementPattern.Stationary,
    patrolRoute: (schedule.patrolRoute as string[]) ?? [],
    patrolIndex: (schedule.patrolIndex as number) ?? 0,
    wanderRadius: (schedule.wanderRadius as number) ?? 1,
    followTargetId: (schedule.followTargetId as string) ?? null,
    speed: (schedule.speed as number) ?? 1,
    lastMovedAt: (schedule.lastMovedAt as string) ?? null,
    metadata: (schedule.metadata as Record<string, unknown>) ?? {},
  };
}

/**
 * Update NPC movement state
 * @param db
 * @param actorId
 * @param worldId
 * @param updates
 * @param nowMs Injected clock for `updated_at`. Defaults to Date.now.
 * @throws {Error} When the NPC movement state does not exist.
 * @returns {Promise<void>}
 */
export async function updateMovementState(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  updates: Partial<NpcMovementState>,
  nowMs?: number,
): Promise<void> {
  await writeMovementState(db, actorId, worldId, updates, nowMs,);
}

/**
 * Update NPC movement state only while the stored location still equals
 * `expectedLocationId` (compare-and-swap). A concurrent tick that moved the
 * NPC first makes the write a no-op, so a reachability check cannot be
 * applied to a location the NPC has already left. A null expectation
 * matches an unplaced NPC.
 * @param db
 * @param actorId
 * @param worldId
 * @param updates
 * @param expectedLocationId Location the caller validated the move against.
 * @param nowMs Injected clock for `updated_at`. Defaults to Date.now.
 * @throws {Error} When the NPC movement state does not exist.
 * @returns {Promise<boolean>} false when the location no longer matched and nothing was written.
 */
export async function updateMovementStateIfAt(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  updates: Partial<NpcMovementState>,
  expectedLocationId: string | null,
  nowMs?: number,
): Promise<boolean> {
  return writeMovementState(db, actorId, worldId, updates, nowMs, expectedLocationId,);
}

/** Shared write: merge the schedule, then update (optionally conditioned on the location). */
async function writeMovementState(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  updates: Partial<NpcMovementState>,
  nowMs: number | undefined,
  expectedLocationId?: string | null,
): Promise<boolean> {
  const current = await getMovementState(db, actorId, worldId,);
  if (!current) { throw new Error("NPC state not found",); }

  const schedule = {
    movementPattern: updates.movementPattern ?? current.movementPattern,
    patrolRoute: updates.patrolRoute ?? current.patrolRoute,
    patrolIndex: updates.patrolIndex ?? current.patrolIndex,
    wanderRadius: updates.wanderRadius ?? current.wanderRadius,
    followTargetId: updates.followTargetId ?? current.followTargetId,
    speed: updates.speed ?? current.speed,
    lastMovedAt: updates.lastMovedAt ?? current.lastMovedAt,
    targetLocationId: updates.targetLocationId ?? current.targetLocationId,
    metadata: updates.metadata ?? current.metadata,
  };

  let query = db
    .updateTable("npc_states",)
    .set({
      location_id: updates.currentLocationId ?? current.currentLocationId,
      schedule: jsonStringifyOr(schedule,),
      updated_at: toDate(nowMs ?? Date.now(),).toISOString(),
    },)
    .where("actor_id", "=", actorId,)
    .where("world_id", "=", worldId,);

  if (expectedLocationId !== undefined) {
    query = expectedLocationId === null
      ? query.where("location_id", "is", null,)
      : query.where("location_id", "=", expectedLocationId,);
  }

  const result = await query.executeTakeFirst();
  return Number(result.numUpdatedRows ?? 0,) > 0;
}
