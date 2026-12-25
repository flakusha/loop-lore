// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Parameter schemas and bounded-formatting helpers for the agent-facing
 * own-run history tools (split from run-history-tools to keep both files
 * under the repository file-size budget).
 */
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { jsonStringifyOr, } from "../../utils";
import {
  type HarnessOwnCall,
  type HarnessOwnRun,
  MAX_OWN_RUN_LIST_LIMIT,
} from "./run-history-db";

/** Max chars kept for the free-text-ish fields (task/error). */
export const MAX_HARNESS_RUN_TEXT_CHARS = 500;
/** Max chars kept for short identifier/status fields. */
export const MAX_HARNESS_RUN_FIELD_CHARS = 128;

/** Max serialized chars of exec-log tail lines kept on top of the line cap. */
export const MAX_RUN_LOG_TAIL_CHARS = 8_000;

/** Shared `{id}` parameter schema for the own-run read tools. */
export const RUN_ID_PARAMETERS: ToolDefinition["parameters"] = {
  type: "object",
  properties: {
    id: { type: "string", minLength: 1, },
  },
  required: ["id",],
  additionalProperties: false,
};

/** Parameter schema for the own-run list/search tool (identity never comes from params). */
export const RUN_LIST_PARAMETERS: ToolDefinition["parameters"] = {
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
export function unbound(tool: string, code: string,): ToolResult {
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
export function cleanField(value: string | null, cap: number,): string | null {
  if (value === null) { return null; }
  const cleaned = value.replace(/\s+/g, " ",).trim().slice(0, cap,);
  return cleaned === "" ? null : cleaned;
}

/**
 * Bounded public projection of one own harness run row (shared by read and list).
 * @param run - raw own run row
 * @returns the capped summary fields only (no exec-log/tool payloads)
 */
export function boundedRun(run: HarnessOwnRun,): Record<string, unknown> {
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

/**
 * Trimmed run id from tool params. Identity fields never come from here.
 * @param params - tool params
 * @returns the id, or null when absent/blank
 */
export function runIdFrom(params: Record<string, unknown>,): string | null {
  const id = typeof params.id === "string" ? params.id.trim() : "";
  return id === "" ? null : id;
}

/** Structured refusal for a missing/blank run id. */
export function idRequired(): ToolResult {
  return {
    content: jsonStringifyOr({ error: "run_id_required", message: "id must be a non-empty string", },),
    isError: true,
  };
}

/** Structured miss: foreign, unknown and unowned ids all land here. */
export function notFound(): ToolResult {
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
export function budgetTail(
  lines: readonly HarnessOwnCall[],
): { lines: HarnessOwnCall[]; truncated: boolean } {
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
export function cleanLine(line: HarnessOwnCall,): HarnessOwnCall {
  return {
    ...line,
    id: line.id.slice(0, MAX_HARNESS_RUN_FIELD_CHARS,),
    status: line.status.slice(0, MAX_HARNESS_RUN_FIELD_CHARS,),
    model: cleanField(line.model, MAX_HARNESS_RUN_FIELD_CHARS,),
    turnId: cleanField(line.turnId, MAX_HARNESS_RUN_FIELD_CHARS,),
    error: cleanField(line.error, MAX_HARNESS_RUN_TEXT_CHARS,),
  };
}

/** Structured refusal for harness_run_list validation and query failures. */
export function runListError(code: string, message: string,): ToolResult {
  return { content: jsonStringifyOr({ error: code, message, },), isError: true, };
}
