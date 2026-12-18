// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Kysely, sql, } from "kysely";
import type { DB, } from "../../../db";
import { jsonStringifyOr, } from "../../../utils";
import {
  getRpgLog,
  type ListWindowOpts,
  parseJsonField,
  resolveListWindow,
} from "../../shared/rpg-service-utils";
import type { CreatePlaythroughInput, Playthrough, } from "./types";
import { PlusDifficulty, } from "./types";

/** */
function getLog() {
  return getRpgLog("replayability",);
}

/**
 * Convert database row to Playthrough interface
 * @param row
 * @returns {Playthrough}
 */
export function rowToPlaythrough(row: any,): Playthrough {
  return {
    id: row.id,
    playerId: row.player_id,
    worldId: row.world_id,
    playthroughNumber: row.playthrough_number,
    difficulty: row.difficulty,
    status: row.status,
    isCompleted: row.status === "completed",
    endingId: row.ending_id,
    endingType: row.ending_type,
    completionTime: row.completion_time,
    choicesMade: row.choices_made,
    secretsFound: row.secrets_found,
    achievementsUnlocked: row.achievements_unlocked,
    metadata: parseJsonField<Record<string, unknown>>(row.metadata, {},),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

/**
 * Get playthrough count for a player in a world
 * @param db
 * @param playerId
 * @param worldId
 * @returns {Promise<number>}
 */
export async function getPlaythroughCount(
  db: Kysely<DB>,
  playerId: string,
  worldId: string,
): Promise<number> {
  const result = await (db as any)
    .selectFrom("playthroughs",)
    .where("player_id", "=", playerId,)
    .where("world_id", "=", worldId,)
    .select((eb: any,) => eb.fn.count("id",).as("count",))
    .executeTakeFirst();

  return Number(result?.count ?? 0,);
}

/**
 * Start a new playthrough
 * @param db
 * @param input
 * @returns {Promise<Playthrough>}
 */
export async function startPlaythrough(
  db: Kysely<DB>,
  input: CreatePlaythroughInput,
): Promise<Playthrough> {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  // Get playthrough number
  const existingCount = await getPlaythroughCount(db, input.playerId, input.worldId,);

  const playthroughData = {
    id,
    player_id: input.playerId,
    world_id: input.worldId,
    playthrough_number: existingCount + 1,
    difficulty: input.difficulty ?? PlusDifficulty.Normal,
    status: "active",
    ending_id: null,
    ending_type: null,
    completion_time: 0,
    choices_made: 0,
    secrets_found: 0,
    achievements_unlocked: 0,
    metadata: jsonStringifyOr(input.metadata ?? {},),
    created_at: now,
    updated_at: now,
    completed_at: null,
  };

  await (db as any).insertInto("playthroughs",).values(playthroughData,).execute();

  getLog().info("Playthrough started", {
    id,
    playerId: input.playerId,
    worldId: input.worldId,
    playthroughNumber: existingCount + 1,
  },);

  return rowToPlaythrough(playthroughData,);
}

/**
 * Get playthrough by ID
 * @param db
 * @param playthroughId
 * @returns {Promise<Playthrough | null>}
 */
export async function getPlaythrough(
  db: Kysely<DB>,
  playthroughId: string,
): Promise<Playthrough | null> {
  const row = await (db as any)
    .selectFrom("playthroughs",)
    .where("id", "=", playthroughId,)
    .selectAll()
    .executeTakeFirst();

  return row ? rowToPlaythrough(row,) : null;
}

/**
 * Get all playthroughs for a player
 * @param db
 * @param playerId
 * @param worldId
 * @param opts - Optional limit/offset window.
 * @returns {Promise<Playthrough[]>}
 */
export async function getPlayerPlaythroughs(
  db: Kysely<DB>,
  playerId: string,
  worldId?: string,
  opts?: ListWindowOpts,
): Promise<Playthrough[]> {
  let query = (db as any)
    .selectFrom("playthroughs",)
    .where("player_id", "=", playerId,)
    .orderBy("playthrough_number", "desc",)
    .orderBy("id", "asc",);

  if (worldId) {
    query = query.where("world_id", "=", worldId,);
  }

  const { limit, offset, } = resolveListWindow(opts,);
  const rows = await query.limit(limit,).offset(offset,).selectAll().execute();
  return Array.from(rows, (row: any,) => rowToPlaythrough(row,),);
}

/**
 * Record a choice made during playthrough
 * @param db
 * @param playthroughId
 * @returns {Promise<void>}
 */
export async function recordChoice(db: Kysely<DB>, playthroughId: string,): Promise<void> {
  // Atomic server-side increment: `choices_made + 1` is evaluated by SQLite,
  // so two concurrent choices cannot clobber each other's tally.
  await db
    .updateTable("playthroughs",)
    .set({
      choices_made: sql`choices_made + 1`,
      updated_at: new Date().toISOString(),
    },)
    .where("id", "=", playthroughId,)
    .execute();
}

/**
 * Record a secret found during playthrough
 * @param db
 * @param playthroughId
 * @param secretId
 * @throws {Error} When the playthrough is missing or was modified concurrently.
 * @returns {Promise<void>}
 */
export async function recordSecretFound(
  db: Kysely<DB>,
  playthroughId: string,
  secretId: string,
): Promise<void> {
  const playthrough = await getPlaythrough(db, playthroughId,);
  if (!playthrough) { throw new Error("Playthrough not found",); }

  // `metadata` is already the parsed object; `secrets` is a plain array on
  // it — re-parsing it as a JSON string would always yield the fallback and
  // silently drop every previously found secret.
  const storedSecrets = playthrough.metadata.secrets;
  const secrets = Array.isArray(storedSecrets,) ? [...storedSecrets,] : [];
  if (!secrets.includes(secretId,)) {
    secrets.push(secretId,);
  }

  const result = await db
    .updateTable("playthroughs",)
    .set({
      secrets_found: secrets.length,
      metadata: jsonStringifyOr({
        ...playthrough.metadata,
        secrets,
      },),
      updated_at: new Date().toISOString(),
    },)
    .where("id", "=", playthroughId,)
    .where("updated_at", "=", playthrough.updatedAt,)
    .executeTakeFirst();

  if (Number(result.numUpdatedRows ?? 0,) === 0) {
    throw new Error(`Playthrough ${playthroughId} was modified concurrently`,);
  }
}
