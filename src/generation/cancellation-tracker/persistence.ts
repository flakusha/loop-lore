// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { resolveInstanceSlugOrNull, } from "../../config/state-dir";
import { GenerationStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { GenerationOptions, } from "../types";
import type { UpdateAttemptStatusOpts, } from "./types";

// ── DB helpers ─────────────────────────────────────────────

/**
 * @param db
 * @param options
 * @param attemptId
 * @param abortSignalId
 * @internal
 * @returns {Promise<void>}
 */
export async function insertAttempt(
  db: Kysely<DB>,
  options: GenerationOptions,
  attemptId: string,
  abortSignalId: string,
): Promise<void> {
  await db
    .insertInto("generation_attempts",)
    .values({
      id: attemptId,
      chat_id: options.chatId,
      parent_message_id: options.parentMessageId,
      actor_id: options.actorId,
      idempotency_key: options.idempotencyKey,
      model_id: options.modelId,
      provider: options.provider,
      status: GenerationStatus.Pending,
      abort_signal_id: abortSignalId,
      cancel_reason: null,
      cancel_reason_detail: null,
      cancel_source: null,
      started_at: new Date().toISOString(),
      completed_at: null,
      prompt_tokens: null,
      completion_tokens: null,
      total_tokens: null,
      generation_time_ms: null,
      error_message: null,
      streaming_chunks_received: null,
      streaming_chars_received: null,
      repetition_score: null,
      repetition_analysis: null,
      policy_analysis: null,
      response_count_in_turn: null,
      parent_attempt_id: options.parentAttemptId ?? null,
      continuation_count: options.continuationNumber ?? null,
      partial_content: options.partialContent ?? null,
      step_index: options.stepIndex ?? 0,
      total_steps: options.totalSteps ?? 1,
      // Stop-and-respond interrupt: NULL = nothing delivered yet.
      // Delivery_confirmed_at flips to a timestamp when the final SSE
      // event is flushed to the client; the partial-response path leaves
      // it NULL so billing queries can exclude undelivered output.
      last_rendered_chunk_index: null,
      delivery_confirmed_at: null,
      // Instance ownership for the boot restart sweep; never fails the write.
      owner_slug: resolveInstanceSlugOrNull(),
    },)
    .execute();
}

/**
 * CAS status write: the UPDATE only lands while the row is still in a
 * non-terminal status, so two racing terminal writers (complete vs
 * cancel vs fail) cannot flip each other's result — first writer wins,
 * later writers update 0 rows. Returns the number of rows updated so
 * callers can skip completion events when they lost the race.
 * @param root0
 * @param root0.db
 * @param root0.attemptId
 * @param root0.status
 * @param root0.extra
 * @internal
 * @returns {Promise<number>} rows updated (0 = row already terminal or gone)
 */
export async function updateAttemptStatus({
  db,
  attemptId,
  status,
  extra,
}: UpdateAttemptStatusOpts,): Promise<number> {
  const update: Record<string, unknown> = {
    status,
    updated_at: new Date().toISOString(),
  };

  if (extra) {
    for (const [key, value,] of Object.entries(extra,)) {
      if (value !== undefined && value !== null) {
        update[key] = value;
      }
    }
  }

  const result = await db
    .updateTable("generation_attempts",)
    .set(update,)
    .where("id", "=", attemptId,)
    .where("status", "in", [
      GenerationStatus.Pending,
      GenerationStatus.Processing,
      GenerationStatus.Streaming,
    ],)
    .execute();

  // ponytail: chain-mock DBs resolve execute() to undefined; real Kysely
  // returns UpdateResult[]. Treat a missing result as won so mock-DB
  // callers keep their existing contract.
  const rows = Array.isArray(result,) ? result : [result,];
  return Number((rows[0] as { numUpdatedRows?: bigint | number } | undefined)?.numUpdatedRows ?? 1,);
}
