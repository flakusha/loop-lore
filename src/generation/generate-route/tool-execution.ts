// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tool execution — gate plugin tools by agent role and run provider tool calls
 * through the plugin registry.
 *
 * Extracted from generate-route.ts (pure refactor, no behavior change).
 *
 * BUG-generation-error-handling-gaps-detector-abort-void-promises:
 * Tool outputs are sanitized before being re-injected into the assistant
 * prompt so an attacker-controlled tool result cannot smuggle
 * `<script>`/on-event HTML into the next LLM turn.
 *
 * BUG-tool-call-result-no-frontend-rendering:
 * When `ctx.db` is supplied, each tool result is also persisted as a
 * chat-visible `messages` row with `content_type = tool_result`, linked
 * back to its tool call via `metadata.tool_call_id`. `parent_id` stays
 * null — the assistant message does not exist yet at this point, so rows
 * correlate through `metadata.tool_call_id` rather than the parent_id FK.
 */

import {
  createCtxCallTool,
  CTX_CALL,
  CTX_TOOLS,
  type ExternalSpawn,
  externalToolsEnabled,
} from "../../harness/external-tools";
import { capabilityName, structureFirstRefusal, TOOL_REGISTRY, type TurnToolState, } from "../../harness/tool-registry";
import { getLogger, type Logger, } from "../../logger";
import { dispatchPluginEvent, emitPluginEvent, } from "../../plugins/event-bus";
import { registry, } from "../../plugins/registry";
import { executePluginTool, } from "../../plugins/tool-executor";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import {
  DANGEROUS_TAGS,
  ON_EVENT_DOUBLE,
  ON_EVENT_SINGLE,
  ON_EVENT_UNQUOTED,
  stripScriptTags,
  stripUnsafeUrlAttributes,
} from "../../regex/html-sanitize";
import { jsonStringifyOr, } from "../../utils";
import type { GenerationMessage, } from "../types";
import { healToolCallArguments, } from "./tool-args-heal";
import { type PersistedToolResult, persistToolResults, } from "./tool-result-persist";

import { rerouteCatalogTool, toolCatalogStamp, } from "../../harness/tool-catalog";

/**
 * Tool execution — gate plugin tools by agent role and run provider tool calls
 * through the plugin registry.
 *
 * Extracted from generate-route.ts (pure refactor, no behavior change).
 *
 * BUG-generation-error-handling-gaps-detector-abort-void-promises:
 * Tool outputs are sanitized before being re-injected into the assistant
 * prompt so an attacker-controlled tool result cannot smuggle
 * `<script>`/on-event HTML into the next LLM turn.
 *
 * BUG-tool-call-result-no-frontend-rendering:
 * When `ctx.db` is supplied, each tool result is also persisted as a
 * chat-visible `messages` row with `content_type = tool_result`, linked
 * back to its tool call via `metadata.tool_call_id`. `parent_id` stays
 * null — the assistant message does not exist yet at this point, so rows
 * correlate through `metadata.tool_call_id` rather than the parent_id FK.
 */

/** Maximum rounds of tool calls in the generation loop. */
export const MAX_TOOL_ROUNDS = 5;

/**
 * Lazily resolve the module logger (null before logger init).
 * @returns the child logger, or null when no root logger exists yet
 */
function log(): Logger | null {
  try {
    return getLogger().child({ module: "generate-route/tool-execution", },);
  } catch {
    return null;
  }
}

/**
 * Strip dangerous HTML from tool output before re-injection into the
 * assistant prompt. `<script>` tags and inline `on*` event handlers are
 * scrubbed; the rest of the content passes through unchanged so legitimate
 * tool output (e.g. JSON, markdown) is not lost.
 * @param content - Raw tool output string.
 * @returns Sanitized content safe for prompt re-use.
 */
export function sanitizeToolOutput(content: string,): string {
  if (!content) { return content; }
  return stripUnsafeUrlAttributes(
    stripScriptTags(content,)
      .replace(ON_EVENT_DOUBLE, "",)
      .replace(ON_EVENT_SINGLE, "",)
      .replace(ON_EVENT_UNQUOTED, "",)
      .replace(DANGEROUS_TAGS, "",),
  );
}

/** Failure shapes eligible for the single vendored reroute seam. */
const REROUTABLE_FAILURE_RE = /(not allowed|permission|denied|unsupported|invalid.*shape|unknown tool)/i;

/** Options for the one native → lean-ctx retry (no per-call guards). */
export interface NativeRerouteOptions {
  /** Canonical native tool name the provider called. */
  toolName: string;
  /** Already-healed arguments of the failed native call. */
  params: Record<string, unknown>;
  /** The native failure, kept verbatim when the reroute is not eligible. */
  nativeResult: ToolResult;
  /** Advertised tool names; when absent the grant is unproven. */
  allowedToolNames?: readonly string[];
  /** Same per-request context/principal as the native call. */
  ctx?: ToolExecutionContext;
  /** Opt-in override for isolated tests; production reads the env flag. */
  enabled?: boolean;
  /** Explicit VENDOR command spawn seam (tests inject). */
  spawn?: ExternalSpawn;
  /** Child cwd (tests inject). */
  cwd?: string;
}

/**
 * Retry an eligible failed native call through the VENDOR-declared lean-ctx
 * tool, with the SAME context and advertised-set gate. A failed retry never
 * replaces the native failure: no silent fallback, no extra permission.
 * @param options - native failure, args, principal context and reroute seams
 * @returns the successful retry result, or the native result unchanged
 */
export async function rerouteNativeToolCall(options: NativeRerouteOptions,): Promise<ToolResult> {
  const native = options.nativeResult;
  if (!native.isError || !REROUTABLE_FAILURE_RE.test(native.content,)) { return native; }
  const vendor = TOOL_REGISTRY.find((entry,) => entry.name === CTX_CALL)?.vendor;
  if (vendor?.level !== "VENDOR" || !CTX_TOOLS.has(options.toolName,)) { return native; }
  if (!(options.enabled ?? externalToolsEnabled())) { return native; }
  if (!options.allowedToolNames?.includes(CTX_CALL,)) { return native; }

  const retry = await executePluginTool(
    createCtxCallTool({
      ...(options.spawn ? { spawn: options.spawn, } : {}),
      ...(options.cwd ? { cwd: options.cwd, } : {}),
    },),
    { tool: options.toolName, args: options.params, },
    options.ctx,
  );

  if (retry.isError) { return native; }
  log()?.warn("native tool call rerouted through lean-ctx", { tool: options.toolName, },);
  return retry;
}

interface ToolCallItem {
  id: string;
  function: { name: string; arguments: string };
}

/**
 * Execution context plus the tool names actually advertised to the provider.
 * A provider response may name any registered tool; execution must still
 * refuse names the actor's role did not offer.
 */
interface ToolCallExecutionContext extends ToolExecutionContext {
  readonly allowedToolNames?: readonly string[];
  /** Capabilities already invoked this turn; enables the structure-first gate. */
  readonly turnState?: TurnToolState;
}

/**
 * Execute tool calls and return tool result messages.
 * @param toolCalls - Tool call items from the provider response
 * @param ctx - Optional per-request execution context (db + actor + chat),
 *   forwarded to tool handlers; builtin tools (e.g. write_memory_note) require it.
 *   `allowedToolNames`, when supplied, is the advertised tool set: no other
 *   name may execute, even if the registry knows it.
 * @returns Tool-result messages to append to the conversation
 */
export async function executeToolCalls(
  toolCalls: ToolCallItem[],
  ctx?: ToolCallExecutionContext,
): Promise<GenerationMessage[]> {
  const allowed = ctx?.allowedToolNames;
  /**
   * Above this size, hashing `allowed` into a Set once beats the per-def
   * linear scan; below it the scan avoids the Set allocation entirely.
   */
  const LINEAR_ALLOWED_SCAN_MAX = 8;
  const allowedSet = allowed !== undefined && allowed.length > LINEAR_ALLOWED_SCAN_MAX
    ? new Set(allowed,)
    : undefined;

  const toolDefs = allowed === undefined
    ? registry.getAllTools()
    : registry.getAllTools().filter((d,) => allowedSet ? allowedSet.has(d.name,) : allowed!.includes(d.name,));

  // One lookup per tool call; first registered definition wins for duplicate names.
  const defsByName = new Map<string, ToolDefinition>();
  for (const def of toolDefs) {
    if (!defsByName.has(def.name,)) { defsByName.set(def.name, def,); }
  }

  const results: PersistedToolResult[] = [];

  for (const tc of toolCalls) {
    const def = defsByName.get(rerouteCatalogTool(tc.function.name,),);
    if (!def) {
      results.push({
        role: "tool",
        content: sanitizeToolOutput(jsonStringifyOr({
          code: "unknown_tool",
          error: `Tool not found: ${tc.function.name}`,
          tool: tc.function.name,
          tool_catalog: toolCatalogStamp(),
        },),),
        tool_call_id: tc.id,
        toolName: tc.function.name,
        toolError: true,
      },);

      continue;
    }

    // Lenient healing first: valid JSON is untouched; near-valid shapes
    // (fences, trailing commas, single/smart quotes, raw newlines, unbalanced
    // brackets) are repaired before the object contract is enforced. Anything
    // still unparseable fails closed below.
    const parsed = healToolCallArguments(tc.function.arguments,);
    if (parsed.ok && parsed.healed) {
      log()?.warn(
        "healed near-valid JSON in tool-call arguments",
        { tool: tc.function.name, healedLength: parsed.healedText.length, },
      );
    }

    if (!parsed.ok) {
      const detail = parsed.error.message;

      results.push({
        role: "tool",
        content: sanitizeToolOutput(jsonStringifyOr({
          error: `tool arguments must be a JSON object: ${detail}`,
          received: tc.function.arguments.slice(0, 200,),
        },),),
        tool_call_id: tc.id,
        toolName: tc.function.name,
        toolError: true,
      },);

      continue;
    }

    const params = parsed.value;
    // TASK-harness-hook-contract: pre-tool hooks may veto this call. Veto
    // aggregation lives here (the caller), not in the event bus; a veto is
    // returned as the existing tool-error result shape and never throws.
    const preHook = await dispatchPluginEvent(
      registry.getAllEventHandlers(),
      "tool.call",
      { tool: tc.function.name, args: params, toolCallId: tc.id, },
      { phase: "pre", tool: tc.function.name, stopOnVeto: true, },
    );

    const hookVeto = preHook.results.find((result,) => result.veto === true);
    if (hookVeto) {
      results.push({
        role: "tool",
        content: sanitizeToolOutput(jsonStringifyOr({
          code: "hook_vetoed",
          error: hookVeto.reason ?? `Tool call vetoed: ${tc.function.name}`,
          tool: tc.function.name,
        },),),
        tool_call_id: tc.id,
        toolName: tc.function.name,
        toolError: true,
      },);

      continue;
    }

    const capability = capabilityName(tc.function.name, params,);
    const structureRefusal = ctx?.turnState
      ? structureFirstRefusal(capability, ctx.turnState.used,)
      : undefined;

    if (structureRefusal !== undefined) {
      results.push({
        role: "tool",
        content: sanitizeToolOutput(jsonStringifyOr({
          code: "structure_first_required",
          error: structureRefusal,
          tool: capability,
        },),),
        tool_call_id: tc.id,
        toolName: tc.function.name,
        toolError: true,
      },);

      continue;
    }

    ctx?.turnState?.used.push(capability,);
    // FEAT-049: route every tool (plugin and builtin) through the ToolExecutor
    // so the timeout + single failure contract is uniform. `executePluginTool`
    // never rejects: handler throws and timeouts come back as `isError`.
    const nativeResult = await executePluginTool(def, params, ctx,);
    const toolResult = await rerouteNativeToolCall({
      toolName: tc.function.name,
      params,
      nativeResult,
      ...(ctx?.allowedToolNames === undefined ? {} : { allowedToolNames: ctx.allowedToolNames, }),
      ...(ctx === undefined ? {} : { ctx, }),
    },);

    results.push({
      role: "tool",
      content: sanitizeToolOutput(toolResult.content,),
      tool_call_id: tc.id,
      toolName: tc.function.name,
      toolError: toolResult.isError === true,
    },);
  }

  // BUG-tool-call-result-no-frontend-rendering: persist each tool result as a
  // chat-visible `messages` row so tool calls leave a record even when the
  // upstream LLM errored, the tool threw, or the registry missed the tool.
  // The inline path writes `parent_id = null` and traces correlation
  // through `metadata.tool_call_id` (the assistant row does not exist yet).
  // The `typeof ctx.db.insertInto` guard is for the existing test fixtures
  // that pass `db: {} as never`; in production ctx.db is always a real
  // Kysely<DB> instance, so a missing `insertInto` here would indicate a
  // wiring bug, not an intended no-op.
  // Inline persist is best-effort: a throw (DB outage, constraint violation,
  // encryption error) must NOT abort the generation loop. Log and continue
  // so the in-memory results still feed the next LLM round, and the
  // assistant message can still be persisted by `storeGenerationResult`
  // downstream. Partial-persist orphan rows are an accepted trade-off — the
  // alternative (failing the whole generation on a persist error) regresses
  // the prior failure mode where tool-result rows were best-effort anyway.
  if (ctx?.db && typeof ctx.db.insertInto === "function" && results.length > 0) {
    try {
      await persistToolResults(ctx, results,);
    } catch (persistError) {
      log()?.error(
        "inline tool-result persist failed; continuing without DB rows",
        persistError instanceof Error ? persistError : new Error(String(persistError,),),
        {
          chatId: ctx.chatId,
          toolCallCount: results.length,
          error: persistError instanceof Error ? persistError.message : String(persistError,),
        },
      );
    }
  }

  // TASK-harness-hook-contract: PostToolBatch join point - fires exactly once
  // per resolved batch, before the caller starts the next provider round.
  // Notify-only (no matcher, post phase); results are ignored.
  if (toolCalls.length > 0) {
    await emitPluginEvent(
      registry.getAllEventHandlers(),
      "tool.batch",
      {
        toolCalls: toolCalls.map((tc,) => ({ id: tc.id, tool: tc.function.name, })),
        results: results.map((result,) => ({
          toolCallId: result.tool_call_id,
          toolName: result.toolName,
          isError: result.toolError === true,
        })),
      },
      { phase: "post", },
    );
  }

  // Bubble-only fields (toolName/toolError) live in `messages.metadata`, not
  // the provider wire format: the OpenAI-compatible path forwards `messages`
  // verbatim, so strip them here to avoid leaking unknown keys upstream.
  return results.map(({ toolName: _toolName, toolError: _toolError, ...rest },) => rest);
}
