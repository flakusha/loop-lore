// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Append-only DB mirror for harness runs/calls.
 *
 * Best-effort: a DB write failure never fails the turn (the JSONL exec log is
 * the primary record; this is the queryable mirror).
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

function warn(event: string, error: unknown, runId: string,): void {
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
