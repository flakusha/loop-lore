// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Agent-facing job-ledger mutation (TASK-harness-receipt-job-ledger-at-dispatch):
 * the ONLY path that mutates `harness_runs` job rows after the writer inserts
 * them. Identity comes from the execution context (db + actor + chat), never
 * from tool params — the schema carries no actor/chat fields, so a foreign
 * principal's rows are unreachable and a miss is indistinguishable from an
 * unknown id. The dispatch reader (`job-ledger.ts`) sanitizes on render; this
 * tool bounds what is stored (whitespace-collapsed, capped).
 */
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { jsonStringifyOr, } from "../../utils";
import { updateHarnessRunJobState, } from "./run-log-db";

/** Canonical job mutation tool name — also a TOOL_REGISTRY row. */
export const HARNESS_JOB_UPDATE = "job_update";

/** Max stored state length (states are short tokens like `blocked`). */
export const MAX_HARNESS_JOB_STATE_CHARS = 64;
/** Max stored note length; the reader caps the rendered section separately. */
export const MAX_HARNESS_JOB_NOTE_CHARS = 500;

/**
 * States a job row may be set to: the terminal run-result vocabulary the
 * `ck_harness_runs_status` CHECK allows (migration 018). ponytail: free-form
 * agent states (blocked/done/...) would need a dedicated jobs table +
 * migration — AC1 forbids a second run store, so the note carries the
 * free-form detail and `state` stays in the result vocabulary.
 */
export const HARNESS_JOB_STATES = ["ok", "error", "timeout", "cancelled",] as const;

/**
 * Structured refusal when the execution context carries no db/actor/chat.
 * @returns the refusal result
 */
function unbound(): ToolResult {
  return {
    content: jsonStringifyOr({ error: "job_update_unbound", message: "job_update requires an execution context", },),
    isError: true,
  };
}

/**
 * Coerce a model-supplied field to a bounded single-line string.
 * @param value - raw param value
 * @param cap - max chars kept
 * @returns the cleaned string ("" for non-strings/blanks)
 */
function cleanField(value: unknown, cap: number,): string {
  if (typeof value !== "string") { return ""; }
  return value.replace(/\s+/g, " ",).trim().slice(0, cap,);
}

/** Update state/note of one of the executing actor+chat's own job rows. */
export const harnessJobUpdateTool: ToolDefinition = {
  name: HARNESS_JOB_UPDATE,
  description:
    "Update the state and/or note of one of this chat's harness job rows (by id from the <harness-job-ledger> section). Only rows belonging to this actor+chat can be updated; other ids fail as not found.",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1, },
      state: { type: "string", enum: [...HARNESS_JOB_STATES,], },
      note: { type: "string", maxLength: MAX_HARNESS_JOB_NOTE_CHARS, },
    },
    required: ["id",],
    additionalProperties: false,
  },
  handler: async (params, ctx,) => {
    if (!ctx?.db || !ctx.actorId || !ctx.chatId) { return unbound(); }

    const id = typeof params.id === "string" ? params.id.trim() : "";
    if (id === "") {
      return {
        content: jsonStringifyOr({ error: "job_id_required", message: "id must be a non-empty string", },),
        isError: true,
      };
    }

    const state = cleanField(params.state, MAX_HARNESS_JOB_STATE_CHARS,);
    const note = cleanField(params.note, MAX_HARNESS_JOB_NOTE_CHARS,);
    if (state === "" && note === "") {
      return {
        content: jsonStringifyOr({ error: "job_update_empty", message: "state or note is required", },),
        isError: true,
      };
    }

    if (state !== "" && !(HARNESS_JOB_STATES as readonly string[]).includes(state,)) {
      return {
        content: jsonStringifyOr({
          error: "job_state_invalid",
          message: `state must be one of: ${HARNESS_JOB_STATES.join(", ",)}`,
        },),
        isError: true,
      };
    }

    const updated = await updateHarnessRunJobState(
      ctx.db,
      { actorId: ctx.actorId, chatId: ctx.chatId, },
      id,
      {
        ...(state !== "" ? { status: state, } : {}),
        ...(note !== "" ? { task: note, } : {}),
      },
    );

    if (!updated) {
      return {
        content: jsonStringifyOr({ error: "job_not_found", message: "no job with that id in this chat", },),
        isError: true,
      };
    }

    return {
      content: jsonStringifyOr({
        id,
        updated: true,
        ...(state !== "" ? { state, } : {}),
        ...(note !== "" ? { note, } : {}),
      },),
      isError: false,
    };
  },
};
