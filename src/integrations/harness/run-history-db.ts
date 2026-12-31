// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 390

/**
 * Own-run history reads over the harness DB mirror: ONE scoped harness_runs
 * row and the bounded exec-log tail of its harness_calls rows. Identity is
 * always the caller's actor/chat scope enforced in the SQL WHERE, never tool
 * params, so a foreign or unknown run id is indistinguishable from not-found.
 * The transcript peek lives in `run-transcript-db.ts`.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import { safeFromBase64Url, } from "../../utils/safe-buffer/base64";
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
      .select(OWN_RUN_COLUMNS,)
      .where("id", "=", runId,)
      .where("actor_id", "=", keys.actorId,)
      .where("chat_id", "=", keys.chatId,)
      .executeTakeFirst();

    return row ? toOwnRun(row,) : null;
  } catch (error) {
    warn("harness run read failed", error, runId,);
    return null;
  }
}

/** Bounded summary columns shared by the own-run read and list. */
const OWN_RUN_COLUMNS = [
  "id",
  "status",
  "task",
  "task_type",
  "model",
  "profile",
  "turn_id",
  "started_at",
  "ended_at",
  "created_at",
  "latency_ms",
  "tokens_in",
  "tokens_out",
  "cost_usd",
  "tool_count",
  "error",
  "git_sha",
  "branch",
  "acp_session_id",
] as const;

/** Raw selected row shape for {@link OWN_RUN_COLUMNS}. */
type OwnRunRow = {
  id: string;
  status: string;
  task: string;
  task_type: string;
  model: string | null;
  profile: string | null;
  turn_id: string | null;
  started_at: string;
  ended_at: string | null;
  created_at: string;
  latency_ms: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_usd: number | null;
  tool_count: number | null;
  error: string | null;
  git_sha: string | null;
  branch: string | null;
  acp_session_id: string | null;
};

/**
 * Map a selected harness_runs row to the bounded own-run shape.
 * @param row - raw selected row
 * @returns the bounded own-run row
 */
function toOwnRun(row: OwnRunRow,): HarnessOwnRun {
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
}

/** Default page size for {@link listOwnHarnessRuns}. */
const DEFAULT_OWN_RUN_LIST_LIMIT = 20;
/** Hard cap on rows returned by one {@link listOwnHarnessRuns} page. */
export const MAX_OWN_RUN_LIST_LIMIT = 50;

/** Decoded keyset position a {@link listOwnHarnessRuns} cursor encodes. */
export interface HarnessRunListCursor {
  startedAt: string;
  createdAt: string;
  id: string;
}

/** Options for {@link listOwnHarnessRuns}. */
export interface HarnessRunListOptions {
  /** Exact `status` match; absent = no filter. */
  status?: string;
  /** Exact `model` match; absent = no filter. */
  model?: string;
  /** Page size, clamped to {@link MAX_OWN_RUN_LIST_LIMIT}; defaults to 20. */
  limit?: number;
  /** Opaque `nextCursor` from a previous page. */
  cursor?: string;
}

/** One bounded page of own harness_runs rows. */
export interface HarnessOwnRunList {
  runs: HarnessOwnRun[];
  nextCursor: string | null;
  /** True when another page exists past `nextCursor`. */
  truncated: boolean;
}

/** Decoded-cursor byte cap: three short strings; anything near this is hostile. */
const MAX_RUN_CURSOR_BYTES = 512;

/**
 * Encode a keyset position as an opaque base64url cursor.
 * @param cursor - keyset position
 * @returns the opaque cursor token, or `""` when serialization fails
 */
export function encodeHarnessRunCursor(cursor: HarnessRunListCursor,): string {
  const encoded = safeJsonStringify(cursor,);
  return encoded.ok ? Buffer.from(encoded.value, "utf8",).toString("base64url",) : "";
}

/**
 * Decode an opaque cursor issued by {@link listOwnHarnessRuns}.
 * @param raw - opaque cursor token
 * @returns the keyset position, or null when absent, oversized, or malformed
 */
export function decodeHarnessRunCursor(raw: string | undefined,): HarnessRunListCursor | null {
  if (!raw) { return null; }
  const bytes = safeFromBase64Url(raw, MAX_RUN_CURSOR_BYTES,);
  if (!bytes.ok) { return null; }
  const decoded = safeJsonParse<{ startedAt?: unknown; createdAt?: unknown; id?: unknown }>(
    bytes.buffer.toString("utf8",),
  );

  if (!decoded.ok) { return null; }
  const { startedAt, createdAt, id, } = decoded.value;
  if (
    typeof startedAt !== "string" || startedAt === "" ||
    typeof createdAt !== "string" || createdAt === "" ||
    typeof id !== "string" || id === ""
  ) {
    return null;
  }

  return { startedAt, createdAt, id, };
}

/**
 * List one bounded page of harness_runs rows the caller owns, newest first.
 * Scope is enforced in the SQL WHERE (`actor_id` + `chat_id`), never by
 * post-filtering. Ordering is `started_at DESC, created_at DESC, id DESC`;
 * pagination is keyset-based so rows inserted mid-walk cannot shift a page.
 * Never throws.
 * @param database - database
 * @param keys - owning actor/chat scope
 * @param options - optional exact filters, page size and opaque cursor
 * @returns the bounded page, or null when the cursor is invalid or the query fails
 */
export async function listOwnHarnessRuns(
  database: Kysely<DB>,
  keys: HarnessRunJoinKeys,
  options: HarnessRunListOptions = {},
): Promise<HarnessOwnRunList | null> {
  const cursor = options.cursor === undefined ? null : decodeHarnessRunCursor(options.cursor,);
  if (options.cursor !== undefined && cursor === null) { return null; }

  const requested = options.limit;
  const limit = typeof requested === "number" && Number.isFinite(requested,) && requested > 0
    ? Math.min(Math.trunc(requested,), MAX_OWN_RUN_LIST_LIMIT,)
    : DEFAULT_OWN_RUN_LIST_LIMIT;

  try {
    let query = database
      .selectFrom("harness_runs",)
      .select(OWN_RUN_COLUMNS,)
      .where("actor_id", "=", keys.actorId,)
      .where("chat_id", "=", keys.chatId,);

    if (options.status !== undefined) {
      query = query.where("status", "=", options.status,);
    }

    if (options.model !== undefined) {
      query = query.where("model", "=", options.model,);
    }

    if (cursor !== null) {
      query = query.where((eb,) =>
        eb.or([
          eb("started_at", "<", cursor.startedAt,),
          eb.and([
            eb("started_at", "=", cursor.startedAt,),
            eb("created_at", "<", cursor.createdAt,),
          ],),
          eb.and([
            eb("started_at", "=", cursor.startedAt,),
            eb("created_at", "=", cursor.createdAt,),
            eb("id", "<", cursor.id,),
          ],),
        ],)
      );
    }

    // One extra row tells us whether another page exists, without a COUNT.
    const rows = await query
      .orderBy("started_at", "desc",)
      .orderBy("created_at", "desc",)
      .orderBy("id", "desc",)
      .limit(limit + 1,)
      .execute();

    const runs = rows.slice(0, limit,).map(toOwnRun,);
    const truncated = rows.length > limit;
    const last = truncated ? rows[limit - 1] : undefined;
    const nextCursor = last
      ? encodeHarnessRunCursor({
        startedAt: last.started_at,
        createdAt: last.created_at,
        id: last.id,
      },) || null
      : null;

    return { runs, nextCursor, truncated, };
  } catch (error) {
    warn("harness run list failed", error, keys.actorId ?? keys.chatId ?? "list",);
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
