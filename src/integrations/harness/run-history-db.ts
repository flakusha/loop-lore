// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Own-run history reads over the harness DB mirror: ONE scoped harness_runs
 * row and the bounded exec-log tail of its harness_calls rows. Identity is
 * always the caller's actor/chat scope enforced in the SQL WHERE, never tool
 * params, so a foreign or unknown run id is indistinguishable from not-found.
 * The transcript peek lives in `run-transcript-db.ts`.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { type HarnessRunJoinKeys, warn, } from "./run-log-db";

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
  acpSessionId: string | null;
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
        "acp_session_id",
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
      acpSessionId: row.acp_session_id,
    };
  } catch (error) {
    warn("harness run read failed", error, runId,);
    return null;
  }
}

/** Max exec-log lines a {@link getOwnRunLogTail} result carries. */
export const MAX_RUN_LOG_TAIL_LINES = 20;

/** One bounded exec-log line (a `harness_calls` row) owned by the caller. */
export interface HarnessOwnCall {
  id: string;
  status: string;
  model: string | null;
  turnId: string | null;
  startedAt: string;
  endedAt: string | null;
  latencyMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  error: string | null;
}

/** Bounded exec-log tail for one own run, oldest line first. */
export interface HarnessOwnLogTail {
  lines: HarnessOwnCall[];
  /** True when older lines exist beyond {@link MAX_RUN_LOG_TAIL_LINES}. */
  truncated: boolean;
}

/**
 * Read the bounded exec-log tail of ONE harness run the caller owns.
 *
 * This is the DB mirror of the append-only JSONL exec log (`harness_calls`),
 * so the instance-global log file is never opened and no other principal's
 * lines are parsed. Scope is enforced in the SQL WHERE (`run_id` +
 * `actor_id` + `chat_id`); the run is checked first so a foreign or unknown id
 * is indistinguishable from not-found. Never throws.
 * @param database - database
 * @param keys - owning actor/chat scope
 * @param runId - harness_runs row id
 * @returns the tail, or null when no own run matches
 */
export async function getOwnRunLogTail(
  database: Kysely<DB>,
  keys: HarnessRunJoinKeys,
  runId: string,
): Promise<HarnessOwnLogTail | null> {
  try {
    const run = await getOwnHarnessRun(database, keys, runId,);
    if (run === null) { return null; }

    const rows = await database
      .selectFrom("harness_calls",)
      .select([
        "id",
        "status",
        "model",
        "turn_id",
        "started_at",
        "ended_at",
        "latency_ms",
        "tokens_in",
        "tokens_out",
        "cost_usd",
        "error",
      ],)
      .where("run_id", "=", runId,)
      .where("actor_id", "=", keys.actorId,)
      .where("chat_id", "=", keys.chatId,)
      .orderBy("started_at", "desc",)
      .orderBy("created_at", "desc",)
      .limit(MAX_RUN_LOG_TAIL_LINES + 1,)
      .execute();

    const truncated = rows.length > MAX_RUN_LOG_TAIL_LINES;
    const lines = rows.slice(0, MAX_RUN_LOG_TAIL_LINES,).reverse().map((row,) => ({
      id: row.id,
      status: row.status,
      model: row.model,
      turnId: row.turn_id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      latencyMs: row.latency_ms,
      tokensIn: row.tokens_in,
      tokensOut: row.tokens_out,
      costUsd: row.cost_usd,
      error: row.error,
    }));

    return { lines, truncated, };
  } catch (error) {
    warn("harness run log tail failed", error, runId,);
    return null;
  }
}
