// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation pipeline error handling: telemetry, buffer signalling, logging.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { isTelemetryEnabled, record, } from "../../telemetry/service";
import { asError, } from "../../utils";
import type { GenDeps, } from "./deps";

/**
 * Bounded telemetry buckets for a failed generation. The raw provider message
 * never leaves the process: telemetry carries a coarse reason + error code
 * (see the privacy contract in `telemetry/service.ts`).
 * @param error - the failure
 * @returns a coarse reason bucket and a short error code
 */
function failureBuckets(error: unknown,): { reason: string; code: string } {
  const err = error instanceof Error ? error : new Error(String(error,),);
  let reason = "error";
  if (err.name === "AbortError" || err.message === "Request cancelled") { reason = "cancelled"; }
  else if (err.message === "Request timed out") { reason = "timeout"; }

  const rawCode = (err as NodeJS.ErrnoException).code ?? err.name;
  return { reason, code: String(rawCode,).slice(0, 64,), };
}

/**
 * Handle generation pipeline errors (telemetry + buffer + logging).
 * @param error
 * @param database
 * @param d
 * @param chatId
 * @param userId
 * @param attemptId
 * @param context - optional model/provider for failure attribution
 * @param context.model
 * @param context.provider
 * @returns {Promise<void>}
 */
export async function handleGenerationError(
  error: unknown,
  database: Kysely<DB>,
  d: GenDeps,
  chatId: string,
  userId: string,
  attemptId?: string,
  context?: { model?: string; provider?: string },
) {
  if (attemptId) {
    try {
      await d.failGeneration({ attemptId, error: asError(error,), db: database, },);
    } catch (err) {
      getLogger().child({ module: "auto-gen", },).warn("failGeneration failed", { err, },);
    }
  }

  if (isTelemetryEnabled()) {
    const { reason, code, } = failureBuckets(error,);
    void record(database, {
      eventType: "generation.failed",
      userId,
      chatId,
      data: {
        reason,
        code,
        ...(context?.model ? { model: context.model, } : {}),
        ...(context?.provider ? { provider: context.provider, } : {}),
      },
    },);
  }

  try {
    const buf = d.getOrCreateBuffer(chatId,);
    buf.signalError(asError(error,).message,);
    d.scheduleBufferCleanup(chatId,);
  } catch (err) {
    getLogger().child({ module: "auto-gen", },).warn("signalError failed", { err, },);
  }

  const err = error instanceof Error ? error : new Error(String(error,),);
  const log = getLogger().child({ module: "auto-gen", },);
  if (err.name === "AbortError" || err.message === "Request cancelled" || err.message === "Request timed out") {
    log.warn("Auto-generation aborted", { reason: err.message, },);
  } else {
    log.error("Auto-generation failed", err,);
  }
}
