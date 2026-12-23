// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 297

/**
 * Agent-facing own-run history read (TASK-harness-read-scope-for-agent-history,
 * own-run-by-id slice): the ONLY path that reads a `harness_runs` row back to
 * an agent. Identity comes from the execution context (db + actor + chat),
 * never from tool params — the schema carries no actor/chat fields, so a
 * foreign principal's rows are unreachable and a miss is indistinguishable
 * from an unknown id (see `getOwnHarnessRun`). Returned fields are the
 * bounded summary set only: no exec-log tails, no tool payloads, no prompt
 * text. Transcript peek and exec-log tail are separate tools below, under the
 * same identity rule.
 */
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { jsonStringifyOr, } from "../../utils";
import {
  decodeHarnessRunCursor,
  getOwnHarnessRun,
  getOwnRunLogTail,
  type HarnessOwnCall,
  type HarnessOwnRun,
  listOwnHarnessRuns,
  MAX_OWN_RUN_LIST_LIMIT,
  MAX_RUN_LOG_TAIL_LINES,
} from "./run-history-db";
import { getOwnRunTranscript, MAX_RUN_TRANSCRIPT_ROWS, } from "./run-transcript-db";

/** Canonical own-run read tool name — also a TOOL_REGISTRY row. */
export const HARNESS_RUN_READ = "harness_run_read";

/** Canonical own-run list/search tool name — also a TOOL_REGISTRY row. */
export const HARNESS_RUN_LIST = "harness_run_list";

/** Max chars kept for the free-text-ish fields (task/error). */
export const MAX_HARNESS_RUN_TEXT_CHARS = 500;
/** Max chars kept for short identifier/status fields. */
export const MAX_HARNESS_RUN_FIELD_CHARS = 128;

/** Canonical own-run transcript peek tool name — also a TOOL_REGISTRY row. */
export const HARNESS_RUN_TRANSCRIPT = "harness_run_transcript";
/** Canonical own-run exec-log tail tool name — also a TOOL_REGISTRY row. */
export const HARNESS_RUN_LOG_TAIL = "harness_run_log_tail";

/** Max serialized chars of exec-log tail lines kept on top of the line cap. */
export const MAX_RUN_LOG_TAIL_CHARS = 8_000;

/** Shared `{id}` parameter schema for the own-run read tools. */
const RUN_ID_PARAMETERS: ToolDefinition["parameters"] = {
  type: "object",
  properties: {
    id: { type: "string", minLength: 1, },
  },
  required: ["id",],
  additionalProperties: false,
};

/** Parameter schema for the own-run list/search tool (identity never comes from params). */
const RUN_LIST_PARAMETERS: ToolDefinition["parameters"] = {
  type: "object",
  properties: {
    status: { type: "string", minLength: 1, maxLength: MAX_HARNESS_RUN_FIELD_CHARS, },
    model: { type: "string", minLength: 1, maxLength: MAX_HARNESS_RUN_FIELD_CHARS, },
    limit: { type: "integer", minimum: 1, maximum: MAX_OWN_RUN_LIST_LIMIT, },
    cursor: { type: "string", minLength: 1, },
  },
  additionalProperties: false,
};

/**
 * Structured refusal when the execution context carries no db/actor/chat.
 * @param tool - canonical tool name
 * @param code - stable machine-readable refusal code
 * @returns the refusal result
 */
function unbound(tool: string, code: string,): ToolResult {
  return {
    content: jsonStringifyOr({
      error: code,
      message: `${tool} requires an execution context`,
    },),
    isError: true,
  };
}

/**
 * Coerce a stored field to a bounded single-line string.
 * @param value - raw stored value
 * @param cap - max chars kept
 * @returns the cleaned string (null for null/blank)
 */
function cleanField(value: string | null, cap: number,): string | null {
  if (value === null) { return null; }
  const cleaned = value.replace(/\s+/g, " ",).trim().slice(0, cap,);
  return cleaned === "" ? null : cleaned;
}

/**
 * Bounded public projection of one own harness run row (shared by read and list).
 * @param run - raw own run row
 * @returns the capped summary fields only (no exec-log/tool payloads)
 */
function boundedRun(run: HarnessOwnRun,): Record<string, unknown> {
  return {
    id: run.id,
    status: cleanField(run.status, MAX_HARNESS_RUN_FIELD_CHARS,),
    task: cleanField(run.task, MAX_HARNESS_RUN_TEXT_CHARS,),
    taskType: cleanField(run.taskType, MAX_HARNESS_RUN_FIELD_CHARS,),
    model: cleanField(run.model, MAX_HARNESS_RUN_FIELD_CHARS,),
    profile: cleanField(run.profile, MAX_HARNESS_RUN_FIELD_CHARS,),
    turnId: cleanField(run.turnId, MAX_HARNESS_RUN_FIELD_CHARS,),
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    latencyMs: run.latencyMs,
    tokensIn: run.tokensIn,
    tokensOut: run.tokensOut,
    costUsd: run.costUsd,
    toolCount: run.toolCount,
    error: cleanField(run.error, MAX_HARNESS_RUN_TEXT_CHARS,),
    gitSha: cleanField(run.gitSha, MAX_HARNESS_RUN_FIELD_CHARS,),
    branch: cleanField(run.branch, MAX_HARNESS_RUN_FIELD_CHARS,),
  };
}

/** Read one bounded harness_runs row owned by the executing actor+chat. */
export const harnessRunReadTool: ToolDefinition = {
  name: HARNESS_RUN_READ,
  description:
    "Read one of this chat's own harness run rows by id (bounded summary fields: status, task, model, profile, tokens, cost, latency, error). Only rows belonging to this actor+chat can be read; other ids fail as not found.",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1, },
    },
    required: ["id",],
    additionalProperties: false,
  },
  handler: async (params, ctx,) => {
    if (!ctx?.db || !ctx.actorId || !ctx.chatId) { return unbound("harness_run_read", "run_read_unbound",); }

    const id = runIdFrom(params,);
    if (id === null) { return idRequired(); }

    const run = await getOwnHarnessRun(
      ctx.db,
      { actorId: ctx.actorId, chatId: ctx.chatId, },
      id,
    );

    if (run === null) { return notFound(); }

    return {
      content: jsonStringifyOr(boundedRun(run,),),
      isError: false,
    };
  },
};

/**
 * Trimmed run id from tool params. Identity fields never come from here.
 * @param params - tool params
 * @returns the id, or null when absent/blank
 */
function runIdFrom(params: Record<string, unknown>,): string | null {
  const id = typeof params.id === "string" ? params.id.trim() : "";
  return id === "" ? null : id;
}

/** Structured refusal for a missing/blank run id. */
function idRequired(): ToolResult {
  return {
    content: jsonStringifyOr({ error: "run_id_required", message: "id must be a non-empty string", },),
    isError: true,
  };
}

/** Structured miss: foreign, unknown and unowned ids all land here. */
function notFound(): ToolResult {
  return {
    content: jsonStringifyOr({ error: "run_not_found", message: "no run with that id in this chat", },),
    isError: true,
  };
}

/**
 * Keep the newest tail lines inside the total char budget.
 * @param lines - cleaned lines, oldest first
 * @returns the budgeted lines (oldest first) and whether any were dropped
 */
function budgetTail(lines: readonly HarnessOwnCall[],): { lines: HarnessOwnCall[]; truncated: boolean } {
  const kept: HarnessOwnCall[] = [];
  let chars = 0;
  for (const line of [...lines,].reverse()) {
    const size = jsonStringifyOr(line,).length;
    if (kept.length > 0 && chars + size > MAX_RUN_LOG_TAIL_CHARS) {
      return { lines: kept.reverse(), truncated: true, };
    }

    kept.push(line,);
    chars += size;
  }

  return { lines: kept.reverse(), truncated: false, };
}

/**
 * Bound one exec-log line's free-text fields for rendering.
 * @param line - raw mirror line
 * @returns the cleaned line
 */
function cleanLine(line: HarnessOwnCall,): HarnessOwnCall {
  return {
    ...line,
    id: line.id.slice(0, MAX_HARNESS_RUN_FIELD_CHARS,),
    status: line.status.slice(0, MAX_HARNESS_RUN_FIELD_CHARS,),
    model: cleanField(line.model, MAX_HARNESS_RUN_FIELD_CHARS,),
    turnId: cleanField(line.turnId, MAX_HARNESS_RUN_FIELD_CHARS,),
    error: cleanField(line.error, MAX_HARNESS_RUN_TEXT_CHARS,),
  };
}

/** Peek at the bounded structure-aware transcript of one own run. */
export const harnessRunTranscriptTool: ToolDefinition = {
  name: HARNESS_RUN_TRANSCRIPT,
  description:
    "Peek at one of this chat's own harness run transcripts by id: bounded structure-aware rows (message ids, statuses, plaintext char counts, tool names, tool-result counts). Never returns message or tool output text. Only runs belonging to this actor+chat can be read; other ids fail as not found.",
  parameters: RUN_ID_PARAMETERS,
  handler: async (params, ctx,) => {
    if (!ctx?.db || !ctx.actorId || !ctx.chatId) {
      return unbound("harness_run_transcript", "run_transcript_unbound",);
    }

    const id = runIdFrom(params,);
    if (id === null) { return idRequired(); }

    const transcript = await getOwnRunTranscript(
      ctx.db,
      { actorId: ctx.actorId, chatId: ctx.chatId, },
      id,
    );

    if (transcript === null) { return notFound(); }

    return {
      content: jsonStringifyOr({
        id,
        acpSessionId: cleanField(transcript.acpSessionId, MAX_HARNESS_RUN_FIELD_CHARS,),
        rowCap: MAX_RUN_TRANSCRIPT_ROWS,
        truncated: transcript.truncated,
        toolResultsTruncated: transcript.toolResultsTruncated,
        rows: transcript.rows,
      },),
      isError: false,
    };
  },
};

/** Read the bounded exec-log tail of one own run (DB mirror lines). */
export const harnessRunLogTailTool: ToolDefinition = {
  name: HARNESS_RUN_LOG_TAIL,
  description:
    "Read the bounded newest tail of one of this chat's own harness run exec logs by id (queryable DB mirror lines: status, model, turn, latency, tokens, cost, error). Only runs belonging to this actor+chat can be read; other ids fail as not found.",
  parameters: RUN_ID_PARAMETERS,
  handler: async (params, ctx,) => {
    if (!ctx?.db || !ctx.actorId || !ctx.chatId) {
      return unbound("harness_run_log_tail", "run_log_unbound",);
    }

    const id = runIdFrom(params,);
    if (id === null) { return idRequired(); }

    const tail = await getOwnRunLogTail(
      ctx.db,
      { actorId: ctx.actorId, chatId: ctx.chatId, },
      id,
    );

    if (tail === null) { return notFound(); }

    const budgeted = budgetTail(tail.lines.map(cleanLine,),);
    return {
      content: jsonStringifyOr({
        id,
        lineCap: MAX_RUN_LOG_TAIL_LINES,
        charCap: MAX_RUN_LOG_TAIL_CHARS,
        truncated: tail.truncated || budgeted.truncated,
        lines: budgeted.lines,
      },),
      isError: false,
    };
  },
};

/** Structured refusal for harness_run_list validation and query failures. */
function runListError(code: string, message: string,): ToolResult {
  return { content: jsonStringifyOr({ error: code, message, },), isError: true, };
}

/** List bounded own harness_runs rows newest-first, cursor-paginated. */
export const harnessRunListTool: ToolDefinition = {
  name: HARNESS_RUN_LIST,
  description:
    "List this chat's own harness run rows newest first (bounded summary fields: status, task, model, profile, tokens, cost, latency, error). Optional exact status/model filters; cursor-paginated pages of at most 50 rows. Only rows belonging to this actor+chat are visible.",
  parameters: RUN_LIST_PARAMETERS,
  handler: async (params, ctx,) => {
    if (!ctx?.db || !ctx.actorId || !ctx.chatId) {
      return unbound(HARNESS_RUN_LIST, "run_list_unbound",);
    }

    const filters: { status?: string; model?: string } = {};
    for (const key of ["status", "model",] as const) {
      const raw = params[key];
      if (raw === undefined || raw === null) { continue; }
      if (typeof raw !== "string") {
        return runListError("run_list_filter_invalid", `${key} must be a string`,);
      }

      const cleaned = cleanField(raw, MAX_HARNESS_RUN_FIELD_CHARS,);
      if (cleaned !== null) { filters[key] = cleaned; }
    }

    let limit: number | undefined;
    if (params.limit !== undefined && params.limit !== null) {
      if (
        typeof params.limit !== "number" || !Number.isInteger(params.limit,) ||
        params.limit < 1 || params.limit > MAX_OWN_RUN_LIST_LIMIT
      ) {
        return runListError(
          "run_list_limit_invalid",
          `limit must be an integer 1-${MAX_OWN_RUN_LIST_LIMIT}`,
        );
      }

      limit = params.limit;
    }

    let cursor: string | undefined;
    if (params.cursor !== undefined && params.cursor !== null) {
      if (typeof params.cursor !== "string" || decodeHarnessRunCursor(params.cursor,) === null) {
        return runListError("run_list_cursor_invalid", "cursor is not a valid page cursor",);
      }

      cursor = params.cursor;
    }

    const page = await listOwnHarnessRuns(
      ctx.db,
      { actorId: ctx.actorId, chatId: ctx.chatId, },
      {
        ...filters,
        ...(limit !== undefined ? { limit, } : {}),
        ...(cursor !== undefined ? { cursor, } : {}),
      },
    );

    if (page === null) {
      return runListError("run_list_failed", "could not list runs in this chat",);
    }

    return {
      content: jsonStringifyOr({
        runs: page.runs.map(boundedRun,),
        nextCursor: page.nextCursor,
        truncated: page.truncated,
      },),
      isError: false,
    };
  },
};
