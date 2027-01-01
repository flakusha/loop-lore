// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory auto-purge service.
 *
 * Detects stale memories (not accessed in N chats) and optionally deletes them.
 * Decays memory strength based on access patterns.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db";
import { getLogger, } from "../logger";
import { toDate, } from "../utils/date";
import { recordAuditLog, } from "./audit";
import type { PurgeConfig, } from "./types";

/**
 * @returns logger scoped to the memory-purge module
 */
function getLog() {
  return getLogger().child({ module: "memory-purge", },);
}

/** Default: mark stale after 10 chats without reference. */
const DEFAULT_STALE_AFTER_CHATS = 10;

// Same 500-id bind-variable policy bound as history-search.ts MAX_CHAIN_IDS.
const MAX_PURGE_IDS = 500;

/**
 * Apply decay to memory confidence.
 * Reduces confidence by decayRate for memories that were accessed.
 * @param db
 * @param opts
 * @param opts.now
 * @returns how many memories had their strength reduced
 */
export async function applyDecay(
  db: Kysely<DB>,
  opts: { now?: Date } = {},
): Promise<number> {
  const now = opts.now ?? new Date();

  const memories = await db
    .selectFrom("actor_memories",)
    .select(["id", "actor_id", "strength", "decay_rate", "last_accessed_at", "created_at",],)
    .where("strength", ">", 0,)
    .where("decay_rate", ">", 0,)
    .execute();

  let affected = 0;
  const auditEntries: Array<
    { memoryId: string; actorId: string; userId: null; action: "decay"; details: Record<string, unknown> }
  > = [];

  for (const mem of memories) {
    // last_accessed_at may be NULL (never accessed / legacy rows). Fall back
    // to created_at, then to now — never the UUID id (new Date(uuid) is
    // Invalid, which made elapsedMs NaN and persisted strength NaN).
    const lastAccessed = mem.last_accessed_at ?? mem.created_at ?? now.toISOString();
    const elapsedMs = now.getTime() - toDate(lastAccessed,).getTime();
    const elapsedDays = Math.max(0, elapsedMs / (1000 * 60 * 60 * 24),);
    const decay = mem.decay_rate * elapsedDays;
    const newStrength = Math.max(0, mem.strength - decay,);

    if (newStrength !== mem.strength) {
      await db
        .updateTable("actor_memories",)
        .set({ strength: newStrength, },)
        .where("id", "=", mem.id,)
        .execute();

      auditEntries.push({
        memoryId: mem.id,
        actorId: mem.actor_id,
        userId: null,
        action: "decay",
        details: {
          oldStrength: mem.strength,
          newStrength,
          decayRate: mem.decay_rate,
          elapsedDays,
        },
      },);

      affected++;
    }
  }

  if (affected > 0) {
    getLog().info("Applied memory decay", { affected, },);
    await recordAuditLog(db, auditEntries,);
  }

  return affected;
}

/**
 * Mark memories as stale or delete them based on purge config.
 * Stale = not accessed in the last N chats.
 * @param db
 * @param config
 * @returns how many memories were marked stale and how many were deleted
 */
export async function purgeStaleMemories(
  db: Kysely<DB>,
  config: Partial<PurgeConfig> = {},
): Promise<{ stale: number; deleted: number }> {
  const {
    staleAfterChats = DEFAULT_STALE_AFTER_CHATS,
    hardDelete = false,
    minConfidence = 0.2,
    minStrength = 0.1,
  } = config;

  const staleThreshold = new Date(Date.now() - staleAfterChats * 24 * 60 * 60 * 1000,).toISOString();

  if (hardDelete) {
    const toDelete = await db
      .selectFrom("actor_memories",)
      .select(["id", "actor_id",],)
      .where((eb,) =>
        eb.or([
          eb("last_accessed_at", "<", staleThreshold,),
          eb("last_accessed_at", "is", null,),
        ],)
      )
      .where("confidence", "<", minConfidence,)
      .where("strength", "<", minStrength,)
      .where("pinned", "!=", "pinned",)
      .execute();

    const deleted = toDelete.length;
    const auditEntries: Array<
      { memoryId: string; actorId: string; userId: null; action: "purge"; details: Record<string, unknown> }
    > = [];

    for (let i = 0; i < toDelete.length; i += MAX_PURGE_IDS) {
      const chunk = toDelete.slice(i, i + MAX_PURGE_IDS,);
      await db
        .deleteFrom("actor_memories",)
        .where("id", "in", chunk.map((mem,) => mem.id),)
        .execute();

      for (const mem of chunk) {
        auditEntries.push({
          memoryId: mem.id,
          actorId: mem.actor_id,
          userId: null,
          action: "purge",
          details: { reason: "hard_delete", staleAfterChats, minConfidence, minStrength, },
        },);
      }
    }

    if (deleted > 0) {
      getLog().info("Purged stale memories", { deleted, staleAfterChats, },);
      await recordAuditLog(db, auditEntries,);
    }

    return { stale: deleted, deleted, };
  }

  // Soft: mark by reducing confidence to near-zero
  const toMark = await db
    .selectFrom("actor_memories",)
    .select(["id", "actor_id",],)
    .where((eb,) =>
      eb.or([
        eb("last_accessed_at", "<", staleThreshold,),
        eb("last_accessed_at", "is", null,),
      ],)
    )
    .where("confidence", ">", minConfidence,)
    .where("strength", "<", minStrength,)
    .where("pinned", "!=", "pinned",)
    .execute();

  const stale = toMark.length;
  const decayAudit: Array<
    { memoryId: string; actorId: string; userId: null; action: "decay"; details: Record<string, unknown> }
  > = [];

  for (let i = 0; i < toMark.length; i += MAX_PURGE_IDS) {
    const chunk = toMark.slice(i, i + MAX_PURGE_IDS,);
    await db
      .updateTable("actor_memories",)
      .set({ confidence: 0.01, },)
      .where("id", "in", chunk.map((mem,) => mem.id),)
      .execute();

    for (const mem of chunk) {
      decayAudit.push({
        memoryId: mem.id,
        actorId: mem.actor_id,
        userId: null,
        action: "decay",
        details: { reason: "soft_stale", staleAfterChats, minConfidence, minStrength, },
      },);
    }
  }

  if (stale > 0) {
    getLog().info("Marked memories as stale", { stale, staleAfterChats, },);
    await recordAuditLog(db, decayAudit,);
  }

  return { stale, deleted: 0, };
}

/**
 * Update last_accessed_at and boost strength when a memory is used in a prompt.
 *
 * Access-recency boost: strength is increased by 0.1 (clamped to 1.0)
 * when a memory is accessed, making recently-used memories more durable.
 * @param db - Kysely instance
 * @param memoryId - ID of the memory to touch
 * @returns {Promise<void>}
 */
export async function touchMemory(
  db: Kysely<DB>,
  memoryId: string,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .updateTable("actor_memories",)
    // ponytail: CASE keeps the shared clamp in the one writer both touches
    // route through; a second function would drift again.
    .set((eb,) => ({
      last_accessed_at: now,
      strength: eb.case().when(eb("strength", ">", 0.9,),).then(1,).else(eb("strength", "+", 0.1,),).end(),
    }))
    .where("id", "=", memoryId,)
    .execute();
}

/**
 * Batch variant of {@link touchMemory}: mark many memories as accessed with
 * one statement. Same semantics per row as the single-memory touch.
 * @param db - Kysely instance
 * @param memoryIds - IDs of the memories to touch; empty input is a no-op
 * @returns {Promise<void>}
 */
export async function touchMemories(
  db: Kysely<DB>,
  memoryIds: string[],
): Promise<void> {
  if (memoryIds.length === 0) { return; }
  const now = new Date().toISOString();
  await db
    .updateTable("actor_memories",)
    .set((eb,) => ({
      last_accessed_at: now,
      strength: eb.case().when(eb("strength", ">", 0.9,),).then(1,).else(eb("strength", "+", 0.1,),).end(),
    }))
    .where("id", "in", memoryIds,)
    .execute();
}
