// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Provider-agnostic XML tool-call fallback parser.
 *
 * Some models (DeepSeek, local/Ollama qwen variants) emit tool calls as XML in
 * the plain content even when tools were advertised. The provider-native path
 * stays preferred: this module only recovers calls when a response carries
 * zero native tool calls. Parsing is pure, deterministic and fails closed —
 * malformed XML or unparsable arguments yield no calls and the plain-text
 * path is left untouched.
 */

import { jsonStringifyOr, safeJsonParse, } from "../../utils";
import type { GenerateResponse, ToolCall, } from "./types";

/** Discriminated result of parsing XML tool calls out of plain content. */
export type XmlToolCallParseResult =
  | { ok: true; calls: ToolCall[] }
  | {
    ok: false;
    reason:
      | "no-xml" // no recognized opener in the content at all
      | "malformed" // opener present but no well-formed block could be parsed
      | "unparsable-args"; // well-formed block, arguments were not valid JSON
  };

const TOOL_CALL_JSON_RE = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
const TOOL_CALL_OPEN_RE = /<tool_call>/;
const INVOKE_RE = /<invoke\s+name="([^"]+)"\s*>([\s\S]*?)<\/invoke>/g;
const PARAM_ATTR_RE = /<parameter\s+name="([^"]+)"\s*>([\s\S]*?)<\/parameter>/g;
const QWEN_FUNCTION_RE = /<function=([^>]+)>([\s\S]*?)<\/function>/g;
const QWEN_PARAM_RE = /<parameter=([^>]+)>([\s\S]*?)<\/parameter>/g;
const FUNCTION_CALLS_OPEN_RE = /<function_calls>/;
const FUNCTION_CALLS_BLOCK_RE = /<function_calls>[\s\S]*?<\/function_calls>/g;

/** Deterministic id prefix for recovered calls (stable across runs). */
const XML_FALLBACK_ID_PREFIX = "xml-fallback-";

/**
 * Parse XML tool calls out of plain model content.
 *
 * Recognized shapes: `<tool_call>{JSON}</tool_call>` (DeepSeek/qwen JSON),
 * `<function_calls><invoke name="…"><parameter name="…">…</parameter></invoke></function_calls>`
 * (legacy XML), and `<tool_call><function=…><parameter=…>…</parameter></function></tool_call>`
 * (qwen XML). No XML present → `no-xml`; an opener that never yields a
 * well-formed call → `malformed`; a well-formed call whose arguments are not
 * valid JSON → `unparsable-args` (block dropped, other blocks still parsed).
 *
 * @throws Never — pure and total.
 */
export function parseXmlToolCalls(content: string,): XmlToolCallParseResult {
  const calls: ToolCall[] = [];
  let blocks = 0;

  for (const match of content.matchAll(TOOL_CALL_JSON_RE,)) {
    blocks++;
    const parsed = parseJsonToolCallBody(match[1] ?? "",);
    if (parsed !== null) {
      calls.push(parsed,);
    }
  }

  const fnCallsMatch = content.match(FUNCTION_CALLS_OPEN_RE,);
  for (const match of content.matchAll(INVOKE_RE,)) {
    blocks++;
    calls.push(makeCall(match[1] ?? "", collectParams(match[2] ?? "", PARAM_ATTR_RE,), calls.length,),);
  }

  for (const match of content.matchAll(QWEN_FUNCTION_RE,)) {
    blocks++;
    calls.push(makeCall(match[1] ?? "", collectParams(match[2] ?? "", QWEN_PARAM_RE,), calls.length,),);
  }

  if (calls.length === 0) {
    if (blocks > 0) {
      return { ok: false, reason: "unparsable-args", };
    }

    if (TOOL_CALL_OPEN_RE.test(content,) || fnCallsMatch !== null) {
      return { ok: false, reason: "malformed", };
    }

    return { ok: false, reason: "no-xml", };
  }

  return { ok: true, calls: calls.map((call, index,) => ({ ...call, id: `${XML_FALLBACK_ID_PREFIX}${index}`, })), };
}

/**
 * Recover tool calls when the provider-native parse produced none. Native
 * toolCalls (even alongside XML-looking text) win unchanged; a cancelled
 * response is never rewritten. Fails closed: unparsable content returns the
 * response byte-identical.
 *
 * @throws Never — pure and total.
 */
export function recoverXmlToolCalls(response: GenerateResponse,): GenerateResponse {
  if (response.toolCalls) {
    return response;
  }

  if (response.finishReason === "cancelled") {
    return response;
  }

  const parsed = parseXmlToolCalls(response.content,);
  if (!parsed.ok) {
    return response;
  }

  return { ...response, toolCalls: parsed.calls, };
}

/**
 * Strip recognized XML tool-call blocks from prose that was streamed to the
 * client. Unrecognized text is untouched; the block shapes match
 * {@link parseXmlToolCalls}.
 * @param content - streamed or final text
 * @returns the same text without recovered tool-call markup
 */
export function stripXmlToolCalls(content: string,): string {
  return content
    .replace(TOOL_CALL_JSON_RE, "",)
    .replace(FUNCTION_CALLS_BLOCK_RE, "",)
    .replace(INVOKE_RE, "",)
    .replace(QWEN_FUNCTION_RE, "",);
}

/** Build a shared-shape ToolCall with a deterministic id. */
function makeCall(name: string, args: Record<string, string>, index: number,): ToolCall {
  return {
    id: `${XML_FALLBACK_ID_PREFIX}${index}`,
    type: "function",
    function: { name: name.trim(), arguments: jsonStringifyOr(args,), },
  };
}

/** Collect `<parameter>` children of one block into a string map. */
function collectParams(body: string, re: RegExp,): Record<string, string> {
  const args: Record<string, string> = {};
  let index = 0;
  for (const match of body.matchAll(re,)) {
    args[match[1] ?? `arg${index}`] = match[2] ?? "";
    index++;
  }

  return args;
}

/**
 * Parse a `<tool_call>` JSON body (`{"name": …, "arguments": …}`); returns
 * null when the body is not a JSON object with a usable name — the block is
 * then dropped (fail closed), never thrown.
 */
function parseJsonToolCallBody(body: string,): ToolCall | null {
  const parsedJson = safeJsonParse(body,);
  if (!parsedJson.ok) {
    return null;
  }

  const parsedBody: unknown = parsedJson.value;

  if (typeof parsedBody !== "object" || parsedBody === null || Array.isArray(parsedBody,)) {
    return null;
  }

  const record = parsedBody as Record<string, unknown>;
  const name = record["name"];
  if (typeof name !== "string" || name.trim() === "") {
    return null;
  }

  const rawArgs = record["arguments"] ?? {};
  const argumentsJson = typeof rawArgs === "string" ? rawArgs : jsonStringifyOr(rawArgs,);
  return {
    id: "",
    type: "function",
    function: { name: name.trim(), arguments: argumentsJson, },
  };
}
