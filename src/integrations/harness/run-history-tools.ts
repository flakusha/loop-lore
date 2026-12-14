// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Agent-facing own-run history read (TASK-harness-read-scope-for-agent-history,
 * own-run-by-id slice): the ONLY path that reads a `harness_runs` row back to
 * an agent. Identity comes from the execution context (db + actor + chat),
 * never from tool params — the schema carries no actor/chat fields, so a
 * foreign principal's rows are unreachable and a miss is indistinguishable
 * from an unknown id (see `getOwnHarnessRun`). Returned fields are the
 * bounded summary set only: no exec-log tails, no tool payloads, no prompt
 * text. Transcript peek and exec-log tail stay later, separately scoped work.
 */
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { jsonStringifyOr, } from "../../utils";
import { getOwnHarnessRun, } from "./run-log-db";

/** Canonical own-run read tool name — also a TOOL_REGISTRY row. */
export const HARNESS_RUN_READ = "harness_run_read";

/** Max chars kept for the free-text-ish fields (task/error). */
export const MAX_HARNESS_RUN_TEXT_CHARS = 500;
/** Max chars kept for short identifier/status fields. */
export const MAX_HARNESS_RUN_FIELD_CHARS = 128;

/**
 * Structured refusal when the execution context carries no db/actor/chat.
 * @returns the refusal result
 */
function unbound(): ToolResult {
  return {
    content: jsonStringifyOr({
      error: "run_read_unbound",
      message: "harness_run_read requires an execution context",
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
    if (!ctx?.db || !ctx.actorId || !ctx.chatId) { return unbound(); }

    const id = typeof params.id === "string" ? params.id.trim() : "";
    if (id === "") {
      return {
        content: jsonStringifyOr({ error: "run_id_required", message: "id must be a non-empty string", },),
        isError: true,
      };
    }

    const run = await getOwnHarnessRun(
      ctx.db,
      { actorId: ctx.actorId, chatId: ctx.chatId, },
      id,
    );

    if (run === null) {
      return {
        content: jsonStringifyOr({ error: "run_not_found", message: "no run with that id in this chat", },),
        isError: true,
      };
    }

    return {
      content: jsonStringifyOr({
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
      },),
      isError: false,
    };
  },
};
