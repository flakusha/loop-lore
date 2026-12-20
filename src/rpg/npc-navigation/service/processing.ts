// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 267

/**
 * NPC movement processing — tick dispatch and per-pattern movement logic
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db";
import { toDate, } from "../../../utils/date";
import { getRpgLog, } from "../../shared/rpg-service-utils";
import { getLocationConnections, } from "./pathfinding";
import { parseSchedule, updateMovementState, updateMovementStateIfAt, } from "./state";
import type { MovementResult, } from "./types";
import { MovementPattern, } from "./types";

/** Options for a movement tick. Every field is optional so existing
 *  callers (`story/game-master/execute`, the HTTP route) stay source
 *  compatible. A seeded tick is fully reproducible: `rng` drives
 *  destination choice and `nowMs` drives every `lastMovedAt` stamp.
 */
export interface MovementTickOptions {
  /** Injected RNG for destination choice. Defaults to Math.random. */
  rng?: () => number;
  /** Injected clock for lastMovedAt stamps. Defaults to Date.now. */
  nowMs?: number;
}

/** Tick context handed to the leaves with defaults already resolved —
 *  one default-resolution site per tick, no leaf re-resolves. */
interface TickCtx {
  rng: () => number;
  nowMs: number;
}

/** Module logger for patrol skips and dropped writes. */
function getLog() {
  return getRpgLog("npc-navigation",);
}

/** Whether `toId` is reachable from `fromId` over the stored connection
 *  graph the movement tick walks (`getLocationConnections`). A null origin
 *  is a placement: only the destination's world is checked. */
async function canReachLocation(
  db: Kysely<DB>,
  worldId: string,
  fromId: string | null,
  toId: string,
): Promise<boolean> {
  if (fromId === toId) { return true; }
  if (!fromId) {
    const target = await db
      .selectFrom("locations",)
      .select("world_id",)
      .where("id", "=", toId,)
      .executeTakeFirst();

    return target?.world_id === worldId;
  }

  // Breadth-first over the tick's own graph; `for...of` on an array visits
  // entries appended during iteration, so the queue needs no index.
  const seen = new Set<string>([fromId,],);
  const queue: string[] = [fromId,];
  for (const id of queue) {
    for (const neighbor of await getLocationConnections(db, id,)) {
      if (neighbor === toId) { return true; }
      if (seen.has(neighbor,)) { continue; }
      seen.add(neighbor,);
      queue.push(neighbor,);
    }
  }

  return false;
}

/**
 * Process NPC movement tick — advance NPCs based on their movement patterns.
 * @param db
 * @param worldId
 * @param opts
 * @returns one movement result per NPC that actually moved this tick
 */
export async function processMovementTick(
  db: Kysely<DB>,
  worldId: string,
  opts: MovementTickOptions = {},
): Promise<MovementResult[]> {
  const ctx: TickCtx = {
    rng: opts.rng ?? Math.random,
    nowMs: opts.nowMs ?? Date.now(),
  };

  const results: MovementResult[] = [];

  // Get all NPCs in the world
  const npcs = await db
    .selectFrom("npc_states",)
    .where("world_id", "=", worldId,)
    .select(["actor_id", "location_id", "schedule",],)
    // Total order: every wander/flee NPC draws from the one shared
    // `ctx.rng` stream in iteration order, so an unordered read makes a
    // seeded tick assign draws to different NPCs run to run. The `id`
    // tie-break makes the order total even if (actor_id, world_id)
    // duplicates slip in via an unguarded carry (see scheduler/store.ts).
    .orderBy("actor_id",)
    .orderBy("id",)
    .execute();

  for (const npc of npcs) {
    const schedule = parseSchedule(npc.schedule,);
    const pattern = schedule.movementPattern ?? MovementPattern.Stationary;

    if (pattern === MovementPattern.Stationary) { continue; }

    const result = await processNpcMovement(
      db,
      npc.actor_id,
      worldId,
      npc.location_id,
      schedule,
      ctx,
    );

    if (result) {
      result.actorId = npc.actor_id;
      results.push(result,);
    }
  }

  return results;
}

/**
 * Process individual NPC movement based on pattern.
 * @param db
 * @param actorId
 * @param worldId
 * @param currentLocationId
 * @param schedule
 * @param ctx
 * @returns the movement performed, or null when the pattern is stationary or the move failed
 */
export async function processNpcMovement(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  currentLocationId: string | null,
  schedule: Record<string, unknown>,
  ctx: TickCtx,
): Promise<MovementResult | null> {
  const pattern = (schedule.movementPattern as string) ?? MovementPattern.Stationary;

  switch (pattern) {
    case MovementPattern.Patrol: {
      return processPatrolMovement(db, actorId, worldId, currentLocationId, schedule, ctx,);
    }

    case MovementPattern.Wander: {
      return moveToRandomNeighbor(db, actorId, worldId, currentLocationId, ctx, MovementPattern.Wander,);
    }

    case MovementPattern.Follow: {
      return processFollowMovement(db, actorId, worldId, currentLocationId, schedule, ctx,);
    }

    case MovementPattern.Flee: {
      return moveToRandomNeighbor(db, actorId, worldId, currentLocationId, ctx, MovementPattern.Flee,);
    }

    default: {
      return null;
    }
  }
}

/**
 * Process patrol movement — follow patrol route.
 * @param db
 * @param actorId
 * @param worldId
 * @param currentLocationId
 * @param schedule
 * @param ctx
 * @returns the step taken along the route, or null when no waypoint was available
 */
export async function processPatrolMovement(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  currentLocationId: string | null,
  schedule: Record<string, unknown>,
  ctx: TickCtx,
): Promise<MovementResult | null> {
  const route = Array.isArray(schedule.patrolRoute,) ? (schedule.patrolRoute as string[]) : [];
  const index = (schedule.patrolIndex as number) ?? 0;

  if (route.length === 0) { return null; }

  const nextIndex = (index + 1) % route.length;
  const nextLocationId = route[nextIndex];

  if (!nextLocationId || nextLocationId === currentLocationId) { return null; }

  if (!(await canReachLocation(db, worldId, currentLocationId, nextLocationId,))) {
    // Fail closed: skip the location write but still advance the route so an
    // unreachable waypoint cannot pin the patrol forever.
    getLog().warn("Patrol waypoint unreachable; skipping", {
      actorId,
      worldId,
      fromLocationId: currentLocationId,
      waypointId: nextLocationId,
      nextIndex,
    },);

    await updateMovementState(db, actorId, worldId, { patrolIndex: nextIndex, }, ctx.nowMs,);
    return {
      success: false,
      fromLocationId: currentLocationId,
      toLocationId: nextLocationId,
      pattern: MovementPattern.Patrol,
      errors: ["unreachable: no path to patrol waypoint",],
    };
  }

  const moved = await updateMovementStateIfAt(
    db,
    actorId,
    worldId,
    {
      currentLocationId: nextLocationId,
      patrolIndex: nextIndex,
      lastMovedAt: toDate(ctx.nowMs,).toISOString(),
    },
    currentLocationId,
    ctx.nowMs,
  );

  if (!moved) {
    getLog().warn("Patrol move dropped: NPC location changed during tick", {
      actorId,
      worldId,
      expectedLocationId: currentLocationId,
      targetLocationId: nextLocationId,
    },);

    return {
      success: false,
      fromLocationId: currentLocationId,
      toLocationId: nextLocationId,
      pattern: MovementPattern.Patrol,
      errors: ["stale: NPC location changed during tick",],
    };
  }

  return {
    success: true,
    fromLocationId: currentLocationId,
    toLocationId: nextLocationId,
    pattern: MovementPattern.Patrol,
    errors: [],
  };
}

/**
 * Move to a random connected location — shared by wander and flee.
 *
 * Draws the destination from `ctx.rng` so the choice is reproducible under
 * an injected seed, and stamps `lastMovedAt` from `ctx.nowMs`.
 * @param db
 * @param actorId
 * @param worldId
 * @param currentLocationId
 * @param ctx
 * @param pattern
 */
async function moveToRandomNeighbor(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  currentLocationId: string | null,
  ctx: TickCtx,
  pattern: MovementPattern,
): Promise<MovementResult | null> {
  if (!currentLocationId) { return null; }

  // Get connected locations
  const connections = await getLocationConnections(db, currentLocationId,);

  if (connections.length === 0) { return null; }

  // Pick random connected location
  const randomIndex = Math.floor(ctx.rng() * connections.length,);
  const nextLocationId = connections[randomIndex];

  if (!nextLocationId || nextLocationId === currentLocationId) { return null; }

  await updateMovementState(db, actorId, worldId, {
    currentLocationId: nextLocationId,
    lastMovedAt: toDate(ctx.nowMs,).toISOString(),
  }, ctx.nowMs,);

  return {
    success: true,
    fromLocationId: currentLocationId,
    toLocationId: nextLocationId,
    pattern,
    errors: [],
  };
}

/**
 * Process follow movement — follow target NPC/player.
 * @param db
 * @param actorId
 * @param worldId
 * @param currentLocationId
 * @param schedule
 * @param ctx
 * @returns the step toward the target, or null when there was nothing to follow
 */
export async function processFollowMovement(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  currentLocationId: string | null,
  schedule: Record<string, unknown>,
  ctx: TickCtx,
): Promise<MovementResult | null> {
  const followTargetId = schedule.followTargetId as string | null;
  if (!followTargetId) { return null; }

  // Get target's current location
  const targetState = await db
    .selectFrom("npc_states",)
    .where("actor_id", "=", followTargetId,)
    .where("world_id", "=", worldId,)
    .select("location_id",)
    .executeTakeFirst();

  if (!targetState?.location_id || targetState.location_id === currentLocationId) {
    return null;
  }

  if (!(await canReachLocation(db, worldId, currentLocationId, targetState.location_id,))) {
    return {
      success: false,
      fromLocationId: currentLocationId,
      toLocationId: targetState.location_id,
      pattern: MovementPattern.Follow,
      errors: ["unreachable: no path to follow target",],
    };
  }

  const moved = await updateMovementStateIfAt(
    db,
    actorId,
    worldId,
    {
      currentLocationId: targetState.location_id,
      lastMovedAt: toDate(ctx.nowMs,).toISOString(),
    },
    currentLocationId,
    ctx.nowMs,
  );

  if (!moved) {
    getLog().warn("Follow move dropped: NPC location changed during tick", {
      actorId,
      worldId,
      expectedLocationId: currentLocationId,
      targetLocationId: targetState.location_id,
    },);

    return {
      success: false,
      fromLocationId: currentLocationId,
      toLocationId: targetState.location_id,
      pattern: MovementPattern.Follow,
      errors: ["stale: NPC location changed during tick",],
    };
  }

  return {
    success: true,
    fromLocationId: currentLocationId,
    toLocationId: targetState.location_id,
    pattern: MovementPattern.Follow,
    errors: [],
  };
}
