// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 332

/**
 * Context pruning integration for auto-generation.
 *
 * Checks context window threshold and runs score-based pruning when
 * the context is critically full. High-importance messages are promoted
 * to memory before removal.
 */
import {
  estimateTokens,
  getThresholdState,
  promoteMessagesToMemories,
  pruneMessages,
} from "../../chat";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";

import {
  type ContextMessageRow,
  contextTokensForPin,
  matchRows,
  probeContext,
  resolveContextTokens,
  resolveDesiredContextTokens,
} from "./context-pruning-plan";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 332
/**
 * Context pruning integration for auto-generation.
 *
 * Checks context window threshold and runs score-based pruning when
 * the context is critically full. High-importance messages are promoted
 * to memory before removal.
 */

/** Server-configured inputs for the context-prune check. */
export interface CheckAndPruneContextOptions {
  database: Kysely<DB>;
  chatId: string;
  requestId?: string;
  /** Desired window from server config; 0/unset follows the model window. */
  recommendedContextTokens?: number;
}
/**
 * True when the SQL probe proves the exact JS path would not prune:
 * empty chat, or even the tokensHi bound stays below critical under
 * the probed window. Ambiguous newest-pin ties never prove it.
 * @param db
 * @param chatId
 * @param recommendedContextTokens
 * @returns true to skip the exact-load path
 */
async function probeProvesNotCritical(
  db: Kysely<DB>,
  chatId: string,
  recommendedContextTokens?: number,
): Promise<boolean> {
  const probe = await probeContext(db, chatId,);
  if (probe.count === 0) { return true; }
  if (probe.ambiguousPinned) { return false; }

  const probeMax = resolveDesiredContextTokens(
    await contextTokensForPin(db, probe.provider, probe.modelId,),
    recommendedContextTokens,
  );

  const probeState = getThresholdState(
    probeMax > 0 ? Math.round((probe.tokensHi / probeMax) * 100,) : 0,
  );

  return probeState !== "critical" && probeState !== "imminent";
}

/**
 * Store promoted prune rows through the ownership-checked writer.
 * @param database
 * @param promotedRows
 * @param chatId
 * @returns number of stored memories
 */
async function promotePrunedRows(
  database: Kysely<DB>,
  promotedRows: readonly ContextMessageRow[],
  chatId: string,
): Promise<number> {
  if (promotedRows.length === 0) { return 0; }

  const log = getLogger().child({ module: "auto-gen", chatId, },);
  const chatCtx = await database
    .selectFrom("chats",)
    .select(["world_id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  const participants = await database
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .execute();

  const participantIds = participants.map((p,) => p.actor_id);
  const participantSet = new Set(participantIds,);
  const byActor = new Map<string, MessageRef[]>();
  for (const row of promotedRows) {
    if (!participantSet.has(row.actor_id,)) { continue; }
    const refs = byActor.get(row.actor_id,) ?? [];
    refs.push({
      messageId: row.id,
      role: row.role as MessageRef["role"],
      content: row.content,
      tokenCount: row.token_count_total ?? estimateTokens(row.content,),
      createdAt: row.created_at,
    },);

    byActor.set(row.actor_id, refs,);
  }

  let promotedCount = 0;
  for (const [actorId, messages,] of byActor) {
    try {
      const stored = await promoteMessagesToMemories(database, {
        messages,
        // pruneMessages already scored and budgeted these rows.
        maxTokens: 0,
        promotionThreshold: 0,
        actorId,
        chatId,
        worldId: chatCtx?.world_id ?? null,
        participantIds,
      },);

      promotedCount += stored.length;
    } catch (error) {
      log.warn("context promotion failed", {
        actorId,
        error: error instanceof Error ? error.message : String(error,),
      },);
    }
  }

  return promotedCount;
}

/**
 * Check context window state and prune if threshold is critical/imminent.
 *
 * The effective window is min(desired, model max) when an operator configured
 * a desired window; otherwise it is the registered model window, falling back
 * to 32K when no model is known. The value comes from server config only —
 * request payloads cannot drive it.
 * @param options.database
 * @param options.chatId
 * @param options.requestId
 * @param options.recommendedContextTokens
 * @returns true if pruning was triggered
 */
export async function checkAndPruneContext(
  options: CheckAndPruneContextOptions,
): Promise<boolean> {
  const { database, chatId, requestId, recommendedContextTokens, } = options;
  const log = getLogger().child({ module: "auto-gen", requestId, },);

  // Fast path: SQL bounds prove the exact JS total is not critical, so
  // the common per-turn check never loads the whole chat history. The
  // exact-load path below still runs whenever bounds straddle the
  // threshold, the newest-pin tie is ambiguous, or pruning triggers.
  // ponytail: critical path still loads all rows for exact JS scoring;
  // replicate scoring in SQL only if profiling shows it matters.
  if (await probeProvesNotCritical(database, chatId, recommendedContextTokens,)) { return false; }

  const recentMessages = await database
    .selectFrom("messages",)
    .select([
      "id",
      "role",
      "content",
      "created_at",
      "token_count_total",
      "actor_id",
      "provider",
      "model_id",
    ],)
    .where("chat_id", "=", chatId,)
    .orderBy("created_at", "asc",)
    .execute();

  if (recentMessages.length === 0) { return false; }

  let totalTokens = 0;
  for (const m of recentMessages) {
    totalTokens += m.token_count_total || estimateTokens(m.content,);
  }

  // The latest model pin identifies the window that produced this context;
  // server config may cap it lower (never raise it past the model window).
  const modelTokens = await resolveContextTokens(database, recentMessages,);
  const maxTokens = resolveDesiredContextTokens(modelTokens, recommendedContextTokens,);

  const threshold = getThresholdState(
    maxTokens > 0 ? Math.round((totalTokens / maxTokens) * 100,) : 0,
  );

  if (threshold !== "critical" && threshold !== "imminent") { return false; }

  log.info("context pruning triggered", { threshold, totalTokens, maxTokens, chatId, },);
  const scorable: ScorableMessage[] = [];
  for (let i = 0; i < recentMessages.length; i++) {
    const m = recentMessages[i];
    if (!m) { continue; }
    scorable.push({
      id: m.id,
      role: m.role,
      content: m.content,
      index: i,
      total: recentMessages.length,
    },);
  }

  const pruneResult = pruneMessages(scorable,);
  if (pruneResult.pruned.length > 0) {
    // Count-only prune output → fetched rows, consuming each duplicate
    // role:content row once so identical texts cannot collapse to one id.
    const prunedRows = matchRows(pruneResult.pruned, recentMessages,);

    // Soft-hide (visibility="auto_hidden"), matching the soft-delete
    // convention used elsewhere. Chunked IN-list updates keep the same
    // per-row end state without one round-trip per pruned message.
    for (let i = 0; i < prunedRows.length; i += 500) {
      await database
        .updateTable("messages",)
        .set({ visibility: "auto_hidden", },)
        .where("id", "in", prunedRows.slice(i, i + 500,).map((r,) => r.id),)
        .execute();
    }

    // Route promoted rows through the real writer with chat/actor ownership.
    const promotedCount = await promotePrunedRows(
      database,
      matchRows(pruneResult.promoted, recentMessages,),
      chatId,
    );

    if (promotedCount > 0) { log.info("context promoted", { promotedCount, chatId, },); }

    log.info("context pruned", {
      pruned: prunedRows.length,
      promoted: pruneResult.promoted.length,
      tokensSaved: pruneResult.tokensSaved,
    },);
  }

  return true;
}

export { resolveDesiredContextTokens, } from "./context-pruning-plan";
