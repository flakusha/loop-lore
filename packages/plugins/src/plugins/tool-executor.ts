// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin ToolExecutor (FEAT-049).
 *
 * Invokes `tool.handler` with a timeout race. Handler errors and timeouts
 * surface as `isError` results using the same `{ error }` content shape as
 * the generation tool loop (`src/generation/generate-route/tool-execution.ts`),
 * so callers observe one failure contract.
 *
 * A declared `tool.policy` is checked here, on every invocation, and never
 * cached: a tool loaded before its tag was known is still gated, and one that
 * gains a tag after a first invocation cannot keep that decision.
 *
 * Path-bearing arguments are additionally confined to the harness worktree
 * root (`./worktree-scope`): outside-scope paths fail unless the call
 * escalated via `ctx.requestRootChange`, in which case the crossing is
 * logged.
 *
 * Community tools, and opt-in local tools, never reach that in-process path:
 * they run behind `./worker-host` with an allowlisted context bridge.
 */

import { assertParamsWithinScope, } from "../../../../src/harness/worktree-scope";
import { assertParamsWithinPrincipalScope, } from "../../../../src/integrations/harness/repo-access/principal-guard";
import { jsonStringifyOr, } from "../../../../src/utils";
import { communitySandboxUsesSubprocess, runSandboxedTool, } from "./sandbox-runner";
import { assertToolPolicySatisfied, } from "./tool-policy";
import type { DestructiveToolSpec, ToolDefinition, ToolExecutionContext, ToolResult, } from "./types";
import { getToolOwner, installToolOriginTracking, needsWorker, runIsolatedTool, } from "./worker-host";

/** Default handler timeout when `tool.timeoutMs` is unset. */
export const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

/**
 * Append a result's trusted `_instruction` guidance to its content so every
 * model-visible consumer carries it without per-caller wiring.
 * @param result - the handler result
 * @returns the result with instruction carriage applied
 */
function attachInstruction(result: ToolResult,): ToolResult {
  const instruction = result.instruction?.trim();
  if (!instruction) return result;
  return { ...result, content: result.content + "\n_instruction: " + instruction, };
}

/** Undo window: a destructive call's receipt stays redeemable for 15 minutes. */
const UNDO_TICKET_TTL_MS = 15 * 60_000;

/** Receipts retained before the oldest is evicted. */
const MAX_UNDO_TICKETS = 100;

interface UndoTicket {
  readonly undo: () => Promise<void>;
  readonly expiresAt: number;
}

/** Undo handles retained per destructive call, keyed by the returned receipt. */
const undoTickets = new Map<string, UndoTicket>();

/** Store an undo handle, pruning expired receipts and evicting the oldest over the bound. */
function retainUndoTicket(receipt: string, undo: () => Promise<void>,): void {
  const now = Date.now();
  for (const [key, ticket,] of undoTickets) {
    if (ticket.expiresAt <= now) undoTickets.delete(key,);
  }

  undoTickets.set(receipt, { undo, expiresAt: now + UNDO_TICKET_TTL_MS, },);
  while (undoTickets.size > MAX_UNDO_TICKETS) {
    const oldest = undoTickets.keys().next().value;
    if (oldest === undefined) break;
    undoTickets.delete(oldest,);
  }
}

/** Reverse one destructive call. False for an unknown, expired or already-used receipt. */
export async function undoPluginTool(receipt: string,): Promise<boolean> {
  const ticket = undoTickets.get(receipt,);
  if (ticket === undefined) return false;
  undoTickets.delete(receipt,);
  if (ticket.expiresAt <= Date.now()) return false;
  await ticket.undo();
  return true;
}

/** Apply instruction carriage and retain an undo ticket for destructive calls. */
function withReceipt(result: ToolResult, destructive: DestructiveToolSpec | undefined,): ToolResult {
  const attached = attachInstruction(result,);
  if (destructive === undefined) return attached;
  const receipt = crypto.randomUUID();
  retainUndoTicket(receipt, () => destructive.undo(receipt,),);
  return { ...attached, metadata: { ...attached.metadata, receipt, }, };
}

// One-time hook on the registry choke point; every addTools call, including
// onLoad registrations, records the tool owner origin before execution.
installToolOriginTracking();

/**
 * Confine path-bearing params to the caller's entitled root. A
 * server-resolved principal decides that root (repo, agent worktree, or an
 * explicit user root); callers without one fall back to the detected
 * worktree root.
 */
async function assertParamsInScope(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  ctx?: ToolExecutionContext,
): Promise<void> {
  if (ctx?.principal !== undefined) {
    const resolution = await assertParamsWithinPrincipalScope({
      toolName: tool.name,
      principal: ctx.principal,
      params,
      explicitRoot: ctx.scope?.root,
    },);

    if (!resolution.ok) {
      throw new Error(`principal scope refused (${resolution.code}): ${resolution.message}`,);
    }

    return;
  }

  await assertParamsWithinScope({
    toolName: tool.name,
    params,
    root: ctx?.scope?.root,
    requestRootChange: ctx?.requestRootChange,
  },);
}

/**
 * Execute a plugin tool.
 * @param tool - Tool definition to execute.
 * @param params - Parameters for the handler.
 * @param ctx - Optional per-request execution context.
 * @returns The handler result, or an `isError` result on throw/timeout.
 */
export async function executePluginTool(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  ctx?: ToolExecutionContext,
): Promise<ToolResult> {
  const timeoutMs = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  const controller = new AbortController();
  // Handlers that ignore `signal` keep the exact same context shape as before.
  const handlerCtx: ToolExecutionContext | undefined = ctx === undefined
    ? undefined
    : { ...ctx, signal: controller.signal, };

  try {
    const owner = getToolOwner(tool,);
    assertToolPolicySatisfied({ ...tool, origin: owner?.origin, },);
    const destructive = tool.writeAuthority === "delete" ? tool.destructive : undefined;
    if (destructive !== undefined) {
      const preview = await destructive.dryRun(params,);
      if (preview.confirmed !== true) {
        return { content: `Tool "${tool.name}" cancelled: dry-run was not confirmed`, isError: true, };
      }
    }

    if (owner && needsWorker(owner,)) {
      await assertParamsInScope(tool, params, ctx,);
      const isolated = owner.origin === "community" && communitySandboxUsesSubprocess()
        ? runSandboxedTool({ tool, owner, params, ctx, timeoutMs, },)
        : runIsolatedTool({ tool, owner, params, ctx, timeoutMs, },);

      return withReceipt(await isolated, destructive,);
    }

    // Residual TOCTOU (accepted): the guard validates the params as passed,
    // but the handler below receives the same original (unresolved) params
    // and opens paths itself — a path component swapped between this check
    // and the handler's open is not re-validated. Closing it fully needs
    // resolve-beneath-style opens (openat2/RESOLVE_BENEATH) or passing the
    // realpath'd targets to the handler.
    await assertParamsInScope(tool, params, ctx,);

    const handler = Promise.resolve(tool.handler(params, handlerCtx,),);
    return await new Promise<ToolResult>((resolve, reject,) => {
      const timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`Tool "${tool.name}" timed out after ${timeoutMs}ms`,),);
      }, timeoutMs,);

      // A pending timeout must not hold the event loop open on its own.
      timer.unref?.();

      handler.then((result,) => {
        clearTimeout(timer,);
        resolve(withReceipt(result, destructive,),);
      }, (error: unknown,) => {
        clearTimeout(timer,);
        reject(error instanceof Error ? error : new Error(String(error,),),);
      },);
    },);
  } catch (error) {
    return {
      content: jsonStringifyOr({ error: error instanceof Error ? error.message : String(error,), },),
      isError: true,
    };
  }
}
