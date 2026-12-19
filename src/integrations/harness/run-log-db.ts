// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Append-only DB mirror for harness runs/calls.
 *
 * Best-effort: a DB write failure never fails the turn (the JSONL exec log is
 * the primary record; this is the queryable mirror). Own-run reads live in
 * `run-history-db.ts` (run summary + exec-log tail) and `run-transcript-db.ts`
 * (transcript peek).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import type { HarnessRunRecord, } from "../../harness/types";
import { getLogger, } from "../../logger";
import { safeJsonStringify, } from "../../utils";

export interface HarnessRunJoinKeys {
  chatId: string | null;
  actorId: string | null;
}

function errMsg(error: unknown,): string {
  return error instanceof Error ? error.message : String(error,);
}

/** Log a best-effort mirror failure without ever throwing (shared by the own-run reads). */
export function warn(event: string, error: unknown, runId: string,): void {
  try {
    getLogger().child({ module: "harness-run-log-db", },).warn(event, { error: errMsg(error,), runId, },);
  } catch {
    // no logger
  }
}

/** Insert one harness_runs row. Never throws. */
export async function recordHarnessRun(
  database: Kysely<DB>,
  record: HarnessRunRecord,
  keys: HarnessRunJoinKeys,
): Promise<void> {
  try {
    const tools = safeJsonStringify(record.tools,);
    await database
      .insertInto("harness_runs",)
      .values({
        id: record.runId,
        principal_id: null,
        principal_kind: null,
        status: record.result,
        task: record.task,
        task_type: record.taskType,
        command: null,
        model: record.model || null,
        git_sha: record.gitSha,
        branch: record.branch,
        turn_id: record.turnId,
        instance_id: record.instanceId ?? null,
        error: record.error,
        error_category: null,
        tools: tools.ok ? tools.value : "[]",
        tool_count: record.toolCount,
        tokens_in: record.tokensIn,
        tokens_out: record.tokensOut,
        cost_usd: record.costUsd,
        latency_ms: record.runMs,
        started_at: record.ts,
        ended_at: record.ts,
        profile: record.profile ?? null,
        flavor: record.flavor ?? null,
        acp_session_id: record.acpSessionId ?? null,
        chat_id: keys.chatId,
        actor_id: keys.actorId,
      },)
      .execute();
  } catch (error) {
    warn("harness run DB write failed", error, record.runId,);
  }
}

/** Insert one harness_calls row for the turn's model call. Never throws. */
export async function recordHarnessCall(
  database: Kysely<DB>,
  record: HarnessRunRecord,
  keys: HarnessRunJoinKeys,
): Promise<void> {
  try {
    await database
      .insertInto("harness_calls",)
      .values({
        id: crypto.randomUUID(),
        run_id: record.runId,
        principal_id: null,
        principal_kind: null,
        status: record.result,
        command: null,
        model: record.model || null,
        git_sha: record.gitSha,
        turn_id: record.turnId,
        error: record.error,
        error_category: null,
        tokens_in: record.tokensIn,
        tokens_out: record.tokensOut,
        cost_usd: record.costUsd,
        latency_ms: record.runMs,
        started_at: record.ts,
        ended_at: record.ts,
        profile: record.profile ?? null,
        flavor: record.flavor ?? null,
        acp_session_id: record.acpSessionId ?? null,
        chat_id: keys.chatId,
        actor_id: keys.actorId,
      },)
      .execute();
  } catch (error) {
    warn("harness call DB write failed", error, record.runId,);
  }
}

/** Record both rows for one dispatched turn. Never throws. */
export async function recordHarnessRunAndCall(
  database: Kysely<DB>,
  record: HarnessRunRecord,
  keys: HarnessRunJoinKeys,
): Promise<void> {
  await recordHarnessRun(database, record, keys,);
  await recordHarnessCall(database, record, keys,);
}

/** Patch for {@link updateHarnessRunJobState}: only the given fields change. */
export interface HarnessRunJobPatch {
  /** New `status` (the ledger `state`). */
  status?: string;
  /** New `task` (the ledger `note`). */
  task?: string;
}

/**
 * Update state/note of ONE job row the caller owns. Scope is enforced in the
 * SQL WHERE (`id` + `actor_id` + `chat_id`), never by post-filtering: a row
 * belonging to another actor/chat simply does not match. Never throws.
 * @param database - database
 * @param keys - owning actor/chat scope
 * @param runId - job (harness_runs) row id
 * @param patch - fields to change
 * @returns true when an own row was updated
 */
export async function updateHarnessRunJobState(
  database: Kysely<DB>,
  keys: HarnessRunJoinKeys,
  runId: string,
  patch: HarnessRunJobPatch,
): Promise<boolean> {
  try {
    const result = await database
      .updateTable("harness_runs",)
      .set({
        ...(patch.status !== undefined ? { status: patch.status, } : {}),
        ...(patch.task !== undefined ? { task: patch.task, } : {}),
      },)
      .where("id", "=", runId,)
      .where("actor_id", "=", keys.actorId,)
      .where("chat_id", "=", keys.chatId,)
      .executeTakeFirst();

    return Number(result.numUpdatedRows ?? 0,) > 0;
  } catch (error) {
    warn("harness run job update failed", error, runId,);
    return false;
  }
}
