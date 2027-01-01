// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ask-user-tool.ts — model-visible `ask_user` builtin: park a question on the
 * executing chat's live generation, publish the pending control frame, and
 * stop the in-flight attempt through the shared ask_user contract.
 *
 * The inline answer resolves via `askUserContract.answer()`; its steer is the
 * resume payload injected through the pending-message route into the shipped
 * send/generation pipeline (XG-04).
 */
import { askUserContract, } from "../generation/ask-user";
import { getActiveAttemptId, } from "../generation/cancellation-manager";
import { insertPendingMessage, } from "../generation/pending-message-store";
import { publishPendingMessageChanges, } from "../integrations/harness/pending-message-sse";
import type { ToolDefinition, ToolResult, } from "../plugins/types";
import { jsonStringifyOr, } from "../utils";

/** Canonical tool name — also a TOOL_REGISTRY row. */
export const ASK_USER = "ask_user";

/**
 * Refusal when the execution context carries no chat.
 * @returns the refusal result
 */
function unbound(): ToolResult {
  return {
    content: jsonStringifyOr({ error: "ask_user_unbound", message: "ask_user requires an execution context", },),
    isError: true,
  };
}

/** Park a question for an inline answer, pausing the executing generation. */
export const askUserTool: ToolDefinition = {
  name: ASK_USER,
  description: "Ask the user a question inline and pause generation until they answer.",
  parameters: {
    type: "object",
    properties: {
      question: { type: "string", minLength: 1, },
    },
    required: ["question",],
    additionalProperties: false,
  },
  handler: async (params, ctx,) => {
    if (!ctx?.chatId) { return unbound(); }
    const question = typeof params.question === "string" ? params.question.trim() : "";
    if (!question) {
      return {
        content: jsonStringifyOr({ error: "question_required", message: "question must be a non-empty string", },),
        isError: true,
      };
    }

    const result = askUserContract.ask({
      chatId: ctx.chatId,
      question,
      attemptId: getActiveAttemptId(ctx.chatId,),
    },);

    if (!result.ok) {
      return {
        content: jsonStringifyOr({ error: result.code, message: result.message, },),
        isError: true,
      };
    }

    // Persist before publishing: a row that fails to write must never surface.
    try {
      await insertPendingMessage(ctx.db, askUserContract.pendingFor(ctx.chatId,)!,);
    } catch {
      askUserContract.withdraw(ctx.chatId, result.askId,);
      return {
        content: jsonStringifyOr({ error: "pending_message_persist_failed", message: "could not park the question", },),
        isError: true,
      };
    }

    // The outbox is the single state-change source: one control frame per ask.
    publishPendingMessageChanges();

    return {
      content: jsonStringifyOr({ askId: result.askId, paused: result.paused, awaiting: "inline_answer", },),
      isError: false,
    };
  },
};
