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
import type { ExtractionKind, } from "../db/enums-story";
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

/** Optional provenance bound alongside promoted rows (mirrors `MemoryProvenance`). */
export interface PromotionProvenance {
  /** Full chain of source message IDs (defaults to none). */
  sourceMessageIds?: string[];
  /** Chat IDs the source chain spans (defaults to the promotion chat). */
  sourceChatIds?: string[];
  /** How the memory was formed; omitted = NULL (unknown). */
  extractionKind?: ExtractionKind;
}

/**
 * Store extracted memories with explicit scope.
 * Extends storeMemories by setting scope on inserted memories.
 * @param db
 * @param actorId
 * @param chatId
 * @param memories
 * @param scope
 * @param provenance - optional source-chain/kind binding for the stored rows
 * @returns ids of the inserted memories
 */
export async function storeMemoriesWithScope(
  db: Kysely<DB>,
  actorId: string,
  chatId: string,
  memories: ExtractedMemory[],
  scope: "character" | "world" | "assistant",
  provenance: PromotionProvenance = {},
): Promise<string[]> {
  const stored: string[] = [];

  // Timeline binding (epic-memory-propagation): a promoted row belongs to the
  // source chat timeline, exactly like `storeMemories`. An unresolvable chat
  // stores NULL - timeline-agnostic (visible everywhere) - rather than
  // guessing (docs/spec/memory-system.md).
  const sourceTimeline = await db
    .selectFrom("chats",)
    .select("timeline_id",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  const sourceMessageIds = provenance.sourceMessageIds ?? [];
  const sourceChatIds = provenance.sourceChatIds ?? [chatId,];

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
        source_message_id: sourceMessageIds[0] ?? null,
        source_message_ids: jsonStringifyOr(sourceMessageIds,),
        source_chat_ids: jsonStringifyOr(sourceChatIds,),
        extraction_kind: provenance.extractionKind ?? null,
        timeline_id: sourceTimeline?.timeline_id ?? null,
        // Promotion is automatic, so it never enters the review workflow.
        review_status: "committed",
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
