// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Request-body construction for the Anthropic provider ────────────
//
// Builds the `POST /v1/messages` JSON body from the shared generate request,
// mapping roles and tool results onto Anthropic's message content blocks.

import type { GenerationMessage, } from "../../gen-types-options";
import type { GenerateRequest, ToolDef, } from "../types";
import type { AnthropicState, AnthropicTextBlock, AnthropicToolResultBlock, } from "./types";

/**
 * @param role
 */
function mapRole(role: GenerationMessage["role"],): "user" | "assistant" {
  // Anthropic Messages only accepts `user`/`assistant`. Map `character`
  // (speaker persona) and `tool` (tool-result turns, handled via blocks).
  if (role === "character") { return "assistant"; }
  return role === "assistant" ? "assistant" : "user";
}

interface AnthropicMessage {
  role: "user" | "assistant";
  content: unknown;
}

function isStableSystem(msg: GenerationMessage,): boolean {
  return msg.cacheBand === undefined || msg.cacheBand === "stable";
}

function appendToolResult(out: AnthropicMessage[], msg: GenerationMessage,): void {
  const block: AnthropicToolResultBlock = {
    type: "tool_result",
    tool_use_id: msg.tool_call_id ?? "",
    content: msg.content ?? "",
  };

  const last = out[out.length - 1];
  if (last?.role === "user" && Array.isArray(last.content,)) {
    last.content = [...(last.content as unknown[]), block,];
  } else {
    out.push({ role: "user", content: [block,], },);
  }
}

/**
 * @param tool
 * @returns {Record<string, unknown>}
 */
export function mapToolDef(tool: ToolDef,): Record<string, unknown> {
  return {
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters,
  };
}

/**
 * Anthropic vision contract: an image-bearing message becomes a content-block
 * array (text + base64 image source). Text-only messages keep bare string
 * content (payload byte-unchanged).
 * @param msg
 */
function toAnthropicContent(msg: GenerationMessage,): unknown {
  if (!msg.images || msg.images.length === 0) { return msg.content ?? ""; }

  const imageBlocks = Array.from(msg.images, (img,) => ({
    type: "image",
    source: { type: "base64", media_type: img.mediaType, data: img.base64, },
  }),);

  return msg.content ? [{ type: "text", text: msg.content, }, ...imageBlocks,] : imageBlocks;
}

/**
 * Build the Anthropic request body, extracting system messages into the
 * top-level `system` field (Anthropic does not accept a `system` role in
 * the messages array).
 * @param messages
 * @returns {{ system: AnthropicTextBlock[]; messages: { role: "assistant" | "user"; content: unknown; }[]; }}
 */
export function buildMessages(
  messages: GenerationMessage[],
): { system: AnthropicTextBlock[]; messages: AnthropicMessage[] } {
  const systemParts: AnthropicTextBlock[] = [];
  const out: AnthropicMessage[] = [];
  let lastStableSystem = -1;
  let lastConversation = -1;

  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content) {
        systemParts.push({ type: "text", text: msg.content, },);
        if (isStableSystem(msg,)) { lastStableSystem = systemParts.length - 1; }
      }

      continue;
    }

    if (msg.role === "tool") {
      appendToolResult(out, msg,);
      if (msg.cacheBand === "conversation") { lastConversation = out.length - 1; }
      continue;
    }

    const role = mapRole(msg.role,);
    out.push({ role, content: toAnthropicContent(msg,), },);
    if (msg.cacheBand === "conversation") { lastConversation = out.length - 1; }
  }

  if (lastStableSystem >= 0) { systemParts[lastStableSystem]!.cache_control = EPHEMERAL_CACHE_CONTROL; }
  if (lastConversation >= 0) { out[lastConversation]!.content = withCacheControl(out[lastConversation]!.content,); }
  return { system: systemParts, messages: out, };
}

/**
 * @param req
 * @param body
 */
function buildToolCallsParam(req: GenerateRequest, body: Record<string, unknown>,): void {
  if (req.tools && req.tools.length > 0) {
    body.tools = Array.from(req.tools, mapToolDef,);
  }
}

/**
 * @param state
 * @param req
 * @param stream
 * @returns {Record<string, unknown>}
 */
export function buildBody(
  state: AnthropicState,
  req: GenerateRequest,
  stream: boolean,
): Record<string, unknown> {
  const { system, messages, } = buildMessages(req.messages,);
  const params = req.params;

  const body: Record<string, unknown> = {
    model: req.model || state.defaultModel,
    max_tokens: params.maxTokens ?? 4096,
    messages,
    stream,
  };

  if (system.length > 0) { body.system = system; }
  if (params.temperature !== undefined) { body.temperature = params.temperature; }
  if (params.topP !== undefined) { body.top_p = params.topP; }
  if (params.stop && params.stop.length > 0) { body.stop_sequences = params.stop; }

  buildToolCallsParam(req, body,);

  // Provider-specific overrides
  for (const [key, value,] of Object.entries(params,)) {
    if (!Object.hasOwn(body, key,) && !(key in STANDARD_KEYS)) {
      body[key] = value;
    }
  }

  return body;
}

/** Keys already mapped to Anthropic body fields — excluded from raw passthrough. */
const STANDARD_KEYS: Record<string, true> = {
  temperature: true,
  maxTokens: true,
  topP: true,
  stream: true,
  stop: true,
  presencePenalty: true,
  frequencyPenalty: true,
  minP: true,
  topK: true,
  typicalP: true,
  repeatPenalty: true,
  dryMultiplier: true,
  dryBase: true,
  dryAllowedLength: true,
  xtcProbability: true,
  dynatempRange: true,
  dynatempExponent: true,
  reasoningBudget: true,
  reasoningEffort: true,
  chatTemplateKwargs: true,
  reasoningFormat: true,
};

const EPHEMERAL_CACHE_CONTROL = { type: "ephemeral", } as const;

function withCacheControl(content: unknown,): unknown {
  if (typeof content === "string") {
    return [{ type: "text", text: content, cache_control: EPHEMERAL_CACHE_CONTROL, },];
  }

  if (Array.isArray(content,) && content.length > 0) {
    const last = content[content.length - 1] as Record<string, unknown>;
    return [...content.slice(0, -1,), { ...last, cache_control: EPHEMERAL_CACHE_CONTROL, },];
  }

  return content;
}
