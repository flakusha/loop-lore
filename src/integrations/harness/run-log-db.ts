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

/** Bounded own-run fields returned by {@link getOwnHarnessRun} (no exec-log/tool payloads). */
export interface HarnessOwnRun {
  id: string;
  status: string;
  task: string;
  taskType: string;
  model: string | null;
  profile: string | null;
  turnId: string | null;
  startedAt: string;
  endedAt: string | null;
  latencyMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  toolCount: number | null;
  error: string | null;
  gitSha: string | null;
  branch: string | null;
}

/**
 * Read ONE harness_runs row the caller owns. Scope is enforced in the SQL
 * WHERE (`id` + `actor_id` + `chat_id`), never by post-filtering: a foreign
 * actor/chat row simply does not match (indistinguishable from unknown id).
 * Never throws.
 * @param database - database
 * @param keys - owning actor/chat scope
 * @param runId - harness_runs row id
 * @returns the bounded row, or null when no own row matches
 */
export async function getOwnHarnessRun(
  database: Kysely<DB>,
  keys: HarnessRunJoinKeys,
  runId: string,
): Promise<HarnessOwnRun | null> {
  try {
    const row = await database
      .selectFrom("harness_runs",)
      .select([
        "id",
        "status",
        "task",
        "task_type",
        "model",
        "profile",
        "turn_id",
        "started_at",
        "ended_at",
        "latency_ms",
        "tokens_in",
        "tokens_out",
        "cost_usd",
        "tool_count",
        "error",
        "git_sha",
        "branch",
      ],)
      .where("id", "=", runId,)
      .where("actor_id", "=", keys.actorId,)
      .where("chat_id", "=", keys.chatId,)
      .executeTakeFirst();

    if (!row) { return null; }
    return {
      id: row.id,
      status: row.status,
      task: row.task,
      taskType: row.task_type,
      model: row.model,
      profile: row.profile,
      turnId: row.turn_id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      latencyMs: row.latency_ms,
      tokensIn: row.tokens_in,
      tokensOut: row.tokens_out,
      costUsd: row.cost_usd,
      toolCount: row.tool_count,
      error: row.error,
      gitSha: row.git_sha,
      branch: row.branch,
    };
  } catch (error) {
    warn("harness run read failed", error, runId,);
    return null;
  }
}
