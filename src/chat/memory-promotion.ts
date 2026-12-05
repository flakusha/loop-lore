// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory Promotion
 *
 * Scope detection and store helpers for the chat context-cut flow.
 * Split from `transitions.ts` to keep that file under the 250-line size
 * limit (see check-file-size).
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../db/schema";
import { assertAssistantScopeMarking, } from "../memory/provision";
import type { ExtractedMemory, } from "../memory/types";
import { jsonStringifyOr, } from "../utils";

/**
 * Detect memory scope from message content.
 * @param _content
 * @param role
 * @param worldId
 * @param _participantIds
 * @returns void
 */
export function detectScope(
  _content: string,
  role: string,
  worldId: string | null,
  _participantIds: string[],
): "character" | "world" | "assistant" {
  if (role === "system" || role === "assistant") {
    return "assistant";
  }

  if (worldId) {
    return "world";
  }

  return "character";
}

/**
 * Store extracted memories with explicit scope.
 * Extends storeMemories by setting scope on inserted memories.
 * @param db
 * @param actorId
 * @param chatId
 * @param memories
 * @param scope
 * @returns void
 */
export async function storeMemoriesWithScope(
  db: Kysely<DB>,
  actorId: string,
  chatId: string,
  memories: ExtractedMemory[],
  scope: "character" | "world" | "assistant",
): Promise<string[]> {
  const stored: string[] = [];

  // Chunked IN lookup (SQLite host-parameter limit) replaces one SELECT per
  // memory. Only the actor's own rows are read, and insert order is untouched.
  const existing = new Set<string>();
  const distinctContents = [...new Set(memories.map((m,) => m.content),),];
  const CHUNK = 500;
  for (let i = 0; i < distinctContents.length; i += CHUNK) {
    const rows = await db
      .selectFrom("actor_memories",)
      .select("content",)
      .where("actor_id", "=", actorId,)
      .where("content", "in", distinctContents.slice(i, i + CHUNK,),)
      .execute();

    for (const row of rows) { existing.add(row.content,); }
  }

  for (const memory of memories) {
    if (existing.has(memory.content,)) { continue; }

    const id = randomUUID();
    await db
      .insertInto("actor_memories",)
      .values({
        id,
        actor_id: actorId,
        content: memory.content,
        memory_type: memory.memoryType,
        confidence: memory.confidence,
        importance: memory.importance,
        keywords: jsonStringifyOr(memory.keywords,),
        emotion_impact: memory.emotionImpact ? jsonStringifyOr(memory.emotionImpact,) : null,
        source_chat_id: chatId,
        scope,
        privacy: "shared",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },)
      .execute();

    // Collapse repeats inside this batch too, as the old per-row SELECT did.
    existing.add(memory.content,);

    // Assistant-role memories are admitted unconditionally by provision's
    // scope rule — drift away from assistant/shared would leak or vanish.
    // Assert the STORED marking (read back by id), not the literal we built:
    // only a read of what the database actually holds can catch drift.
    if (scope === "assistant") {
      const row = await db
        .selectFrom("actor_memories",)
        .select(["scope", "privacy",],)
        .where("id", "=", id,)
        .executeTakeFirstOrThrow();

      assertAssistantScopeMarking({ scope: row.scope, privacy: row.privacy, },);
    }

    stored.push(id,);
  }

  return stored;
}
