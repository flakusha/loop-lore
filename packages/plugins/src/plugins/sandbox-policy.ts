// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Process-wide P2.1-P2.3 sandbox policy: isolation mode and bounded quotas.
 */

import type { CommunitySandboxMode, SandboxQuotas, } from "./sandbox-types";

let communitySandboxMode: CommunitySandboxMode = "worker";

/** Current community sandbox mode (default: worker). */
export function getCommunitySandboxMode(): CommunitySandboxMode {
  return communitySandboxMode;
}

/** Opt-in switch for P2.1: route community tool isolation through subprocess. */
export function setCommunitySandboxMode(mode: CommunitySandboxMode,): void {
  communitySandboxMode = mode;
}

/** True when community tools should use the subprocess runner. */
export function communitySandboxUsesSubprocess(): boolean {
  return communitySandboxMode === "subprocess";
}

/** Default call quotas: 1 MiB stdout, 256 KiB stderr, 64 RPC calls, 4 concurrent, 30s timeout. */
export const DEFAULT_SANDBOX_QUOTAS: Readonly<SandboxQuotas> = {
  maxStdoutBytes: 1_048_576,
  maxStderrBytes: 262_144,
  maxRpcCalls: 64,
  maxRpcLineBytes: 65_536,
  maxConcurrentCalls: 4,
  maxTimeoutMs: 30_000,
};

let activeQuotas: SandboxQuotas = DEFAULT_SANDBOX_QUOTAS;

function positiveInt(value: number | undefined, fallback: number,): number {
  return typeof value === "number" && Number.isFinite(value,) && value >= 1
    ? Math.floor(value,)
    : fallback;
}

function resolveSandboxQuotas(
  override?: Partial<SandboxQuotas>,
  base: SandboxQuotas = DEFAULT_SANDBOX_QUOTAS,
): SandboxQuotas {
  return {
    maxStdoutBytes: positiveInt(override?.maxStdoutBytes, base.maxStdoutBytes,),
    maxStderrBytes: positiveInt(override?.maxStderrBytes, base.maxStderrBytes,),
    maxRpcCalls: positiveInt(override?.maxRpcCalls, base.maxRpcCalls,),
    maxRpcLineBytes: positiveInt(override?.maxRpcLineBytes, base.maxRpcLineBytes,),
    maxConcurrentCalls: positiveInt(override?.maxConcurrentCalls, base.maxConcurrentCalls,),
    maxTimeoutMs: positiveInt(override?.maxTimeoutMs, base.maxTimeoutMs,),
  };
}

/** Effective process-wide sandbox quota defaults. */
export function getSandboxQuotas(): SandboxQuotas {
  return activeQuotas;
}

/** Override process-wide sandbox quota defaults; non-positive/non-finite values use defaults. */
export function setSandboxQuotas(partial: Partial<SandboxQuotas> = {},): void {
  activeQuotas = resolveSandboxQuotas(partial, DEFAULT_SANDBOX_QUOTAS,);
}

function clampSandboxTimeout(timeoutMs: number, maxTimeoutMs: number,): number {
  const requested = Number.isFinite(timeoutMs,) && timeoutMs >= 1
    ? Math.floor(timeoutMs,)
    : DEFAULT_SANDBOX_QUOTAS.maxTimeoutMs;
  return Math.min(requested, maxTimeoutMs,);
}

/** Effective per-call quotas and clamped timeout for one sandboxed invocation. */
export function resolveSandboxCallLimits(
  override: Partial<SandboxQuotas> | undefined,
  timeoutMs: number,
): { quotas: SandboxQuotas; timeoutMs: number; } {
  const quotas = resolveSandboxQuotas(override, activeQuotas,);
  return { quotas, timeoutMs: clampSandboxTimeout(timeoutMs, quotas.maxTimeoutMs,), };
}
