// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { jsonParseOr, uid, } from "../../../utils";
import { type ListWindowOpts, resolveListWindow, } from "../../shared/rpg-service-utils";
import type { IntimacyPair, } from "./types";

/**
 * Convert a DB row to an IntimacyPair.
 * @param row
 * @param row.id
 * @param row.actor_id
 * @param row.target_actor_id
 * @param row.world_id
 * @param row.score
 * @param row.action_history
 * @param row.unlocked_thresholds
 * @param row.created_at
 * @param row.updated_at
 * @returns {IntimacyPair}
 */
export function rowToPair(row: {
  id: string;
  actor_id: string;
  target_actor_id: string;
  world_id: string | null;
  score: number;
  action_history: string;
  unlocked_thresholds: string;
  created_at: string;
  updated_at: string;
},): IntimacyPair {
  return {
    id: row.id,
    actorId: row.actor_id,
    targetActorId: row.target_actor_id,
    worldId: row.world_id,
    score: row.score,
    actionHistory: jsonParseOr(row.action_history, [],),
    unlockedThresholds: jsonParseOr(row.unlocked_thresholds, [],),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Get or create an intimacy pair between two actors.
 * Intimacy is symmetric — (A,B) and (B,A) share the same score.
 * @param db
 * @param actorId
 * @param targetActorId
 * @param worldId
 * @returns {Promise<IntimacyPair>}
 */
export async function getPair(
  db: Kysely<DB>,
  actorId: string,
  targetActorId: string,
  worldId: string | null = null,
): Promise<IntimacyPair> {
  const row = await db
    .selectFrom("character_intimacy",)
    .where("actor_id", "=", actorId,)
    .where("target_actor_id", "=", targetActorId,)
    .where("world_id", "is", worldId,)
    .selectAll()
    .executeTakeFirst();

  if (row) {
    return rowToPair(row,);
  }

  // Create new pair with score 0. A concurrent first-touch wins the
  // (actor, target, world) unique key instead — re-read their row.
  const now = new Date().toISOString();
  const id = uid();

  try {
    await db
      .insertInto("character_intimacy",)
      .values({
        id,
        actor_id: actorId,
        target_actor_id: targetActorId,
        world_id: worldId,
        score: 0,
        action_history: "[]",
        unlocked_thresholds: "[]",
        created_at: now,
        updated_at: now,
      },)
      .execute();
  } catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    const message = cause instanceof Error ? cause.message : String(cause ?? "",);
    const lostRace = code === "SQLITE_CONSTRAINT_UNIQUE" || /UNIQUE constraint failed/.test(message,);
    if (!lostRace) { throw cause; }
    const winner = await db
      .selectFrom("character_intimacy",)
      .where("actor_id", "=", actorId,)
      .where("target_actor_id", "=", targetActorId,)
      .where("world_id", "is", worldId,)
      .selectAll()
      .executeTakeFirst();

    if (winner) { return rowToPair(winner,); }
    throw cause;
  }

  return {
    id,
    actorId,
    targetActorId,
    worldId,
    score: 0,
    actionHistory: [],
    unlockedThresholds: [],
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Get all intimacy pairs for an actor (optionally in a world).
 * @param db
 * @param actorId
 * @param worldId
 * @param opts - Optional limit/offset window.
 * @returns {Promise<IntimacyPair[]>}
 */
export async function getActorPairs(
  db: Kysely<DB>,
  actorId: string,
  worldId?: string | null,
  opts?: ListWindowOpts,
): Promise<IntimacyPair[]> {
  let query = db
    .selectFrom("character_intimacy",)
    .where("actor_id", "=", actorId,)
    .orderBy("score", "desc",)
    .orderBy("id", "asc",);

  if (worldId !== undefined && worldId !== null) {
    query = query.where("world_id", "=", worldId,);
  } else if (worldId === null) {
    query = query.where("world_id", "is", null,);
  }

  const { limit, offset, } = resolveListWindow(opts,);
  const rows = await query.limit(limit,).offset(offset,).selectAll().execute();
  return Array.from(rows, (r,) => rowToPair(r,),);
}
