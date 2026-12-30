// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory storage — persistence half of the extraction pipeline.
 *
 * `extractMemories` (extraction.ts) produces candidates; this module
 * deduplicates and persists them, binding the source message chain and
 * writing audit rows.
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../db";
import { ChatVisibility, } from "../db/enums";
import type { ExtractionKind, } from "../db/enums-story";
import { getLogger, } from "../logger";
import { jsonParseOr, jsonStringifyOr, } from "../utils";
import { recordAuditLog, } from "./audit";
import { embedText, storeEmbedding, } from "./embeddings";
import { MAX_CHAIN_IDS, } from "./history-search";
import type { ExtractedMemory, } from "./types";

/** Chain binding persisted alongside each stored memory. */
export interface MemoryProvenance {
  /** Full chain of source message IDs (defaults to the single triggering message). */
  sourceMessageIds?: string[];
  /** Chat IDs the source chain spans (defaults to the triggering chat). */
  sourceChatIds?: string[];
  /** How the memory was formed (defaults to "single_response"). */
  extractionKind?: ExtractionKind;
  /** Review workflow state for the stored rows (defaults to "committed"). */
  reviewStatus?: "pending" | "committed";
  /** User who triggered the storage (recorded in audit log, not persisted). */
  userId?: string | null;
}

/**
 * @returns logger scoped to the memory-extraction module
 */
export function getLog() {
  return getLogger().child({ module: "memory-extraction", },);
}

/**
 * Store extracted memories in the database.
 * Deduplicates against existing memories for the same actor.
 * Binds the source message chain for try-hard reconstruction.
 * @param db
 * @param actorId
 * @param chatId
 * @returns how many memories were inserted (deduplicated rows excluded)
 * @param memories
 * @param provenance - chain binding; defaults to single-message single_response
 */
export async function storeMemories(
  db: Kysely<DB>,
  actorId: string,
  chatId: string,
  memories: ExtractedMemory[],
  provenance: MemoryProvenance = {},
): Promise<number> {
  const sourceMessageIds = (provenance.sourceMessageIds ?? []).slice(0, MAX_CHAIN_IDS,);
  const sourceChatIds = (provenance.sourceChatIds ?? [chatId,]).slice(0, MAX_CHAIN_IDS,);
  const extractionKind = provenance.extractionKind ?? "single_response";

  // Loop + audit are one atomic unit: per-row autocommit leaves a partial,
  // unaudited batch behind when any statement fails mid-sequence
  // (BUG-memory-extraction-store-writes-memories-without-a-transactio).
  // Rows committed by this call, indexed after the transaction closes so a
  // slow embedding provider never holds the write lock.
  const inserted: Array<{ id: string; content: string }> = [];
  const stored = await db.transaction().execute(async (trx,) => {
    let stored = 0;
    // Timeline binding (epic-memory-propagation): memories don't propagate
    // between timelines by default, so a new row is bound to the source
    // chat's timeline. An unresolvable chat row stores NULL —
    // timeline-agnostic (visible everywhere) — rather than guessing.
    const sourceChat = await trx
      .selectFrom("chats",)
      .select(["timeline_id", "nsfw_override", "world_id", "visibility",],)
      .where("id", "=", chatId,)
      .executeTakeFirst();

    // Extracted memories inherit privacy from their source chat: public chats
    // produce shared memories; private/unlisted (and unresolvable) chats stay
    // owner-only.
    const sourcePrivacy = sourceChat?.visibility === ChatVisibility.Public ? "shared" : "private";

    // Rating stamp (NS-memory-rating): the same override order the NSFW gate
    // uses (chat > world > default enabled) plus the source actor rating,
    // stored in the existing `context` JSON column - no migration.
    const sourceWorldOverride = sourceChat?.world_id
      ? (await trx.selectFrom("worlds",).select("nsfw_override",).where("id", "=", sourceChat.world_id,)
        .executeTakeFirst())?.nsfw_override
      : null;

    const sourceNsfwOverride = sourceChat?.nsfw_override ?? sourceWorldOverride ?? null;
    const sourceNsfwEnabled = sourceNsfwOverride !== "disabled";
    const sourceActor = await trx
      .selectFrom("actors",)
      .select("content_rating",)
      .where("id", "=", actorId,)
      .executeTakeFirst();

    const nsfwContext = jsonStringifyOr({
      nsfw: {
        enabled: sourceNsfwEnabled,
        rating: sourceNsfwEnabled ? sourceActor?.content_rating ?? "sfw" : "sfw",
      },
    },);

    const auditEntries: Array<
      { memoryId: string; actorId: string; userId: string | null; action: "create"; details: Record<string, unknown> }
    > = [];

    // Chunked IN lookup (SQLite host-parameter limit) replaces one SELECT per
    // memory. Reads stay inside the transaction and scoped to this actor.
    const existing = new Set<string>();
    const distinctContents = [...new Set(memories.map((m,) => m.content),),];
    const CHUNK = 500;
    for (let i = 0; i < distinctContents.length; i += CHUNK) {
      const rows = await trx
        .selectFrom("actor_memories",)
        .select("content",)
        .where("actor_id", "=", actorId,)
        .where("content", "in", distinctContents.slice(i, i + CHUNK,),)
        .execute();

      for (const row of rows) { existing.add(row.content,); }
    }

    for (const memory of memories) {
      if (existing.has(memory.content,)) {
        continue;
      }

      const id = randomUUID();
      await trx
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
          extraction_kind: extractionKind,
          scope: "character",
          privacy: sourcePrivacy,
          timeline_id: sourceChat?.timeline_id ?? null,
          context: nsfwContext,
          review_status: provenance.reviewStatus ?? "committed",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },)
        .execute();

      inserted.push({ id, content: memory.content, },);

      // Collapse repeats inside this batch too, as the old per-row SELECT did.
      existing.add(memory.content,);

      auditEntries.push({
        memoryId: id,
        actorId,
        userId: provenance.userId ?? null,
        action: "create",
        details: {
          source: extractionKind,
          memoryType: memory.memoryType,
          confidence: memory.confidence,
          importance: memory.importance,
          sourceChatId: chatId,
          sourceMessageIds,
        },
      },);

      stored++;
    }

    if (stored > 0) {
      getLog().info("Stored extracted memories", { actorId, chatId, count: stored, },);
      await recordAuditLog(trx, auditEntries,);
    }

    return stored;
  },);

  // Vector indexing (CM-embedding-writer): semantic recall only sees rows
  // with a stored embedding. Failures are non-fatal - the memory row is
  // already durable and the memory.embed-backfill cron retries unindexed rows.
  for (const row of inserted) {
    try {
      const vector = await embedText(row.content,);
      await storeEmbedding(db, row.id, vector,);
    } catch (err) {
      getLog().debug("memory embedding skipped (provider unavailable)", {
        memoryId: row.id,
        err: err instanceof Error ? err.message : String(err,),
      },);

      break;
    }
  }

  return stored;
}

/**
 * Resolve whether extracted memories need user review: explicit reviewMode
 * wins; otherwise the user's detailLevel setting ("Basic"/"Detailed" review,
 * "Immersion" silently commits — docs/frontend/chat/memories.md).
 * @param db
 * @param opts
 * @param opts.reviewMode
 * @param opts.userId
 * @returns "pending" when the user must review, otherwise "committed"
 */
export async function resolveReviewStatus(
  db: Kysely<DB>,
  opts: { reviewMode?: string; userId?: string | null },
): Promise<"pending" | "committed"> {
  if (opts.reviewMode === "review") { return "pending"; }
  if (opts.reviewMode === "auto") { return "committed"; }
  if (opts.userId) {
    const user = await db
      .selectFrom("users",)
      .select("settings",)
      .where("id", "=", opts.userId,)
      .executeTakeFirst();

    const settings = jsonParseOr<{ detailLevel?: string }>(user?.settings ?? "{}", {},);
    if (settings.detailLevel === "Basic" || settings.detailLevel === "Detailed") {
      return "pending";
    }
  }

  return "committed";
}
