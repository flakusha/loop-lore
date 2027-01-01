// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin EventBus dispatch (FEAT-048, TASK-harness-hook-contract).
 *
 * Invokes every handler registered for `event` in registration order with
 * error isolation: a throwing handler is reported via `onError` and does
 * not prevent later handlers from running. Handlers may narrow themselves
 * with a tool matcher and a hook phase; pre-phase callers can collect
 * returned `HookResult`s and short-circuit on the first veto. Veto
 * aggregation (deciding what a veto does) stays with the caller.
 */

import { getLogger, } from "../../../../src/logger";
import type { EventHandlerDefinition, HookPhase, HookResult, } from "./types";

/** Options for {@link emitPluginEvent} and {@link dispatchPluginEvent}. */
export interface EmitOptions {
  /** Called for each handler that throws; defaults to a logged warning. */
  onError?: (error: unknown, handler: EventHandlerDefinition,) => void;
  /** Phase being dispatched; mismatched handlers are skipped. Defaults to `"post"`. */
  phase?: HookPhase;
  /** Tool name tested against handler matchers. Omit for non-tool events. */
  tool?: string;
  /** Pre-phase callers: stop invoking handlers after the first `veto: true`. */
  stopOnVeto?: boolean;
}

/** Outcome of {@link dispatchPluginEvent}: invoked count + collected handler results. */
export interface PluginEventDispatchResult {
  /** Number of matching handlers invoked (including ones that threw). */
  invoked: number;
  /** Returned `HookResult`s in registration order (throwing handlers contribute none). */
  results: HookResult[];
}

/**
 * Dispatch `event` to all matching handlers and discard returned results.
 * @param handlers - All registered event handlers.
 * @param event - Event name to match.
 * @param data - Payload passed to each handler.
 * @param opts - Optional phase/tool matcher and error reporter.
 * @returns Number of matching handlers invoked (including ones that threw).
 */
export async function emitPluginEvent(
  handlers: EventHandlerDefinition[],
  event: string,
  data?: unknown,
  opts?: EmitOptions,
): Promise<number> {
  return (await dispatchPluginEvent(handlers, event, data, opts,)).invoked;
}

/**
 * Dispatch `event` to all matching handlers, collecting returned `HookResult`s.
 * Handlers run sequentially in registration order with error isolation. The
 * harness dispatcher owns veto aggregation; pass `stopOnVeto` when a pre-phase
 * caller wants to short-circuit after the first veto.
 * @param handlers - All registered event handlers.
 * @param event - Event name to match.
 * @param data - Payload passed to each handler.
 * @param opts - Optional phase/tool matcher and error reporter.
 * @returns Invoked count and collected handler results.
 */
export async function dispatchPluginEvent(
  handlers: EventHandlerDefinition[],
  event: string,
  data?: unknown,
  opts?: EmitOptions,
): Promise<PluginEventDispatchResult> {
  const phase = opts?.phase ?? "post";
  const tool = opts?.tool;
  let invoked = 0;
  const results: HookResult[] = [];

  for (const handler of handlers) {
    if (handler.event !== event) continue;
    if (!matchesDispatch(handler, phase, tool,)) continue;
    invoked += 1;
    try {
      const result = await handler.handler(data,);
      if (result != null) {
        results.push(result,);
        if (opts?.stopOnVeto && result.veto === true) break;
      }
    } catch (error) {
      reportHandlerError(error, handler, event, opts?.onError,);
    }
  }

  return { invoked, results, };
}

/** Whether a handler's phase and optional tool matcher admit this dispatch. */
function matchesDispatch(handler: EventHandlerDefinition, phase: HookPhase, tool: string | undefined,): boolean {
  if ((handler.phase ?? "post") !== phase) return false;
  const matcher = handler.matcher;
  if (!matcher) return true;

  if (matcher.tool !== undefined && matcher.tool !== "*" && matcher.tool !== tool) return false;
  if (matcher.toolPattern !== undefined && matcher.toolPattern !== "*") {
    if (tool === undefined || tool === "") return false;
    try {
      if (!new RegExp(matcher.toolPattern,).test(tool,)) return false;
    } catch {
      // An invalid pattern matches nothing rather than widening a hook's scope.
      return false;
    }
  }

  return true;
}

/**
 * Report a throwing handler: the caller-supplied reporter, else a logged warning.
 */
function reportHandlerError(
  error: unknown,
  handler: EventHandlerDefinition,
  event: string,
  onError: EmitOptions["onError"],
): void {
  if (onError) {
    onError(error, handler,);
    return;
  }

  try {
    getLogger().warn("plugin event handler failed", {
      module: "plugins",
      event,
      error: error instanceof Error ? error.message : String(error,),
    },);
  } catch {
    // An uninitialised logger must never turn a handler failure into a crash.
  }
}
