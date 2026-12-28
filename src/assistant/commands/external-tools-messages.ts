// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-message builders shared by the `/rtk`, `/ctx`, `/tools` and `/mcp`
 * handlers (`external-tools.ts`). Every text is an `assistant.externalTools.*`
 * catalog descriptor, so the dispatch seam renders it in the requester's
 * locale; the tool output itself stays an opaque (untrusted) parameter.
 */
import type { ToolResult, } from "../../plugins/types";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, type SystemMessageParam, } from "./registry";

/** Chat rows stay readable; the tool result itself is already capped at 64 KiB. */
export const CHAT_OUTPUT_LIMIT = 8000;

/** Shared refusal message for every user-worktree denial. */
export const WORKTREE_DENIED = msg("assistant.externalTools.worktreeDenied",);

/**
 * Wrap a tool result as an untrusted system message (label plus body, cut at
 * the chat limit).
 * @param label - caller-facing name of the tool that ran
 * @param result - the tool's output
 * @returns the untrusted result row
 */
export function formatResult(label: string, result: ToolResult,): CommandResult {
  const raw = result.content;
  const body: SystemMessageParam = raw.length > CHAT_OUTPUT_LIMIT
    ? msg("assistant.externalTools.truncated", {
      content: raw.slice(0, CHAT_OUTPUT_LIMIT,),
      limit: CHAT_OUTPUT_LIMIT,
    },)
    : raw;

  return sys(
    result.isError === true ? "assistant.externalTools.resultFailed" : "assistant.externalTools.result",
    { label, body, },
    { untrusted: true, },
  );
}

/**
 * @param name - the disabled command
 * @returns the opt-in notice for a disabled external command
 */
export function disabledResult(name: string,): CommandResult {
  return sys("assistant.externalTools.disabled", { name, },);
}

/**
 * @param code - stable refusal code
 * @param message - refusal reason (a catalog descriptor or engine text)
 * @returns the refusal row
 */
export function worktreeRefusal(code: string, message: SystemMessageParam,): CommandResult {
  return sys("assistant.externalTools.worktreeRefused", { code, message, },);
}
