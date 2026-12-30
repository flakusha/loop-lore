// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * P2.2 narrow RPC capability surface for the subprocess sandbox.
 *
 * Default deny: only explicitly allowlisted ops are dispatched. The host
 * validates op name and args before acting; unknown/denied ops return a
 * structured error. No db, fs, env, raw config secrets, network, or arbitrary
 * host imports are exposed through this surface.
 */

import { getChildLogger, } from "@loop-lore/core/logger";

/** Wire version for sandbox RPC messages. */
export const SANDBOX_RPC_VERSION = 1 as const;

/** Explicit allowlist of host capability ops. Anything else is denied. */
export const SANDBOX_RPC_ALLOWED_OPS = ["log", "ping",] as const;
export type SandboxRpcOp = (typeof SANDBOX_RPC_ALLOWED_OPS)[number];

const ALLOWED_OPS: Record<string, true> = { log: true, ping: true, };

export type SandboxLogLevel = "debug" | "info" | "warn" | "error";
const LOG_LEVELS: Record<SandboxLogLevel, true> = { debug: true, info: true, warn: true, error: true, };

/** Log capability args (validated by host). */
export interface SandboxRpcLogArgs {
  readonly level: SandboxLogLevel;
  readonly message: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

/** RPC request line sent from child -> host over stdout. */
export interface SandboxRpcCall {
  readonly v: 1;
  readonly type: "rpc";
  readonly id: string;
  /** Untrusted op name on the wire; dispatcher validates against allowlist. */
  readonly op: string;
  readonly args: unknown;
}

/** RPC response line sent from host -> child over stdin. */
export type SandboxRpcResponse = {
  readonly v: 1;
  readonly type: "rpc_result";
  readonly id: string;
  readonly ok: true;
  readonly value: unknown;
} | { readonly v: 1; readonly type: "rpc_result"; readonly id: string; readonly ok: false; readonly error: string };

/** Minimal audit context for dispatch (no secrets). */
export interface SandboxRpcDispatchContext {
  readonly pluginName: string;
  readonly toolName: string;
}

/**
 * Narrow capabilities exposed to sandboxed tool handlers.
 * No db, fs, env, config secrets, network, or host imports.
 */
export interface SandboxCapabilities {
  log(level: SandboxLogLevel, message: string, meta?: Record<string, unknown>,): Promise<void>;
  ping(): Promise<{ pong: true }>;
}

/** True when `op` is in the explicit allowlist. */
export function isSandboxRpcOp(op: string,): op is SandboxRpcOp {
  return Object.hasOwn(ALLOWED_OPS, op,);
}

/** Parse a stdout line as an RPC call; returns undefined for non-RPC lines. */
export function asSandboxRpcCall(value: unknown,): SandboxRpcCall | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) return undefined;
  const v = value as { v?: unknown; type?: unknown; id?: unknown; op?: unknown; args?: unknown };
  if (v.v !== SANDBOX_RPC_VERSION || v.type !== "rpc") return undefined;
  if (typeof v.id !== "string" || v.id.length === 0) return undefined;
  if (typeof v.op !== "string" || v.op.length === 0) return undefined;
  return { v: SANDBOX_RPC_VERSION, type: "rpc", id: v.id, op: v.op, args: v.args, };
}

/** Parse an stdin line as an RPC response; returns undefined for non-matching lines. */
export function asSandboxRpcResponse(value: unknown,): SandboxRpcResponse | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) return undefined;
  const v = value as { v?: unknown; type?: unknown; id?: unknown; ok?: unknown; error?: unknown; value?: unknown };
  if (v.v !== SANDBOX_RPC_VERSION || v.type !== "rpc_result") return undefined;
  if (typeof v.id !== "string" || v.id.length === 0) return undefined;
  if (v.ok === false && typeof v.error === "string") {
    return { v: SANDBOX_RPC_VERSION, type: "rpc_result", id: v.id, ok: false, error: v.error, };
  }

  if (v.ok === true) {
    return { v: SANDBOX_RPC_VERSION, type: "rpc_result", id: v.id, ok: true, value: v.value, };
  }

  return undefined;
}

function asLogArgs(value: unknown,): SandboxRpcLogArgs | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) return undefined;
  const v = value as { level?: unknown; message?: unknown; meta?: unknown };
  if (typeof v.level !== "string" || !Object.hasOwn(LOG_LEVELS, v.level,)) return undefined;
  if (typeof v.message !== "string") return undefined;
  if (v.meta !== undefined) {
    if (typeof v.meta !== "object" || v.meta === null || Array.isArray(v.meta,)) return undefined;
    return { level: v.level as SandboxLogLevel, message: v.message, meta: v.meta as Record<string, unknown>, };
  }

  return { level: v.level as SandboxLogLevel, message: v.message, };
}

function dispatchLog(
  args: unknown,
  ctx: SandboxRpcDispatchContext,
): { ok: true; value: { logged: true } } | { ok: false; error: string } {
  const parsed = asLogArgs(args,);
  if (!parsed) return { ok: false, error: "invalid log args", };
  const logger = getChildLogger("plugin-sandbox-rpc",);
  if (logger) {
    const payload = { plugin: ctx.pluginName, tool: ctx.toolName, ...(parsed.meta ? { meta: parsed.meta, } : {}), };
    switch (parsed.level) {
      case "debug":
        logger.debug(parsed.message, payload,);
        break;
      case "info":
        logger.info(parsed.message, payload,);
        break;
      case "warn":
        logger.warn(parsed.message, payload,);
        break;
      case "error":
        logger.error(parsed.message, undefined, payload,);
        break;
    }
  }

  return { ok: true, value: { logged: true, }, };
}

/**
 * Validate and dispatch a sandbox RPC call. Unknown/denied ops return a
 * structured error; no db/fs/env/secrets/network access exists here.
 */
export async function dispatchSandboxRpc(
  call: SandboxRpcCall,
  ctx: SandboxRpcDispatchContext,
): Promise<SandboxRpcResponse> {
  if (!isSandboxRpcOp(call.op,)) {
    return { v: SANDBOX_RPC_VERSION, type: "rpc_result", id: call.id, ok: false, error: `denied rpc op: ${call.op}`, };
  }

  switch (call.op) {
    case "log": {
      const result = dispatchLog(call.args, ctx,);
      return result.ok
        ? { v: SANDBOX_RPC_VERSION, type: "rpc_result", id: call.id, ok: true, value: result.value, }
        : { v: SANDBOX_RPC_VERSION, type: "rpc_result", id: call.id, ok: false, error: result.error, };
    }

    case "ping":
      return { v: SANDBOX_RPC_VERSION, type: "rpc_result", id: call.id, ok: true, value: { pong: true, }, };
    default: {
      // Exhaustiveness guard: allowlist/op union must stay in sync.
      const _never: never = call.op;
      return {
        v: SANDBOX_RPC_VERSION,
        type: "rpc_result",
        id: call.id,
        ok: false,
        error: `denied rpc op: ${String(_never,)}`,
      };
    }
  }
}
