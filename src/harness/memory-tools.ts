// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness-scoped memory tools: read/write `scope = "harness"` memories for
 * the executing chat only. Identity and isolation come from the execution
 * context (db + actor + chat), never from tool params.
 */
import {
  MAX_HARNESS_RECALL,
  recallHarnessMemories,
  storeHarnessMemory,
} from "../memory/harness-recall";
import type { ToolDefinition, ToolResult, } from "../plugins/types";
import { jsonStringifyOr, } from "../utils";

/** Canonical read tool name — also a TOOL_REGISTRY row. */
export const MEMORY_RECALL = "memory_recall";
/** Canonical write tool name — also a TOOL_REGISTRY row. */
export const MEMORY_REMEMBER = "memory_remember";

/**
 * Structured refusal when the execution context carries no db/actor/chat.
 * @returns the refusal result
 */
function unbound(): ToolResult {
  return {
    content: jsonStringifyOr({ error: "memory_unbound", message: "memory tools require an execution context", },),
    isError: true,
  };
}

/** Read harness memories for the executing chat (newest first). */
export const memoryRecallTool: ToolDefinition = {
  name: MEMORY_RECALL,
  description: "Recall harness-scoped memories stored for this chat (newest first). Optional limit (max 20).",
  parameters: {
    type: "object",
    properties: { limit: { type: "integer", minimum: 1, maximum: 20, }, },
    additionalProperties: false,
  },
  handler: async (params, ctx,) => {
    if (!ctx?.db || !ctx.actorId || !ctx.chatId) { return unbound(); }
    const raw = typeof params.limit === "number" && Number.isFinite(params.limit,)
      ? Math.trunc(params.limit,)
      : MAX_HARNESS_RECALL;

    const limit = Math.min(Math.max(raw, 1,), 20,);
    const memories = await recallHarnessMemories(ctx.db, ctx.actorId, ctx.chatId, limit,);
    return {
      content: jsonStringifyOr({
        memories: memories.map((m,) => ({ id: m.id, content: m.content, createdAt: m.createdAt, })),
      },),
      isError: false,
    };
  },
};

/** Store one harness-scoped memory for the executing chat. */
export const memoryRememberTool: ToolDefinition = {
  name: MEMORY_REMEMBER,
  description: "Store one harness-scoped memory for this chat so later harness turns in the same chat can recall it.",
  parameters: {
    type: "object",
    properties: {
      content: { type: "string", minLength: 1, },
      keywords: { type: "array", items: { type: "string", }, },
    },
    required: ["content",],
    additionalProperties: false,
  },
  handler: async (params, ctx,) => {
    if (!ctx?.db || !ctx.actorId || !ctx.chatId) { return unbound(); }
    const content = typeof params.content === "string" ? params.content : "";
    if (content.trim() === "") {
      return {
        content: jsonStringifyOr({ error: "memory_content_required", message: "content must be a non-empty string", },),
        isError: true,
      };
    }

    const keywords = Array.isArray(params.keywords,)
      ? params.keywords.filter((k,): k is string => typeof k === "string")
      : [];

    const id = await storeHarnessMemory(ctx.db, ctx.actorId, ctx.chatId, content, keywords,);
    if (id === null) {
      return {
        content: jsonStringifyOr({ error: "memory_store_failed", message: "memory could not be stored", },),
        isError: true,
      };
    }

    return { content: jsonStringifyOr({ id, stored: true, },), isError: false, };
  },
};
