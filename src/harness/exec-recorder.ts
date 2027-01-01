// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Exec-log recorder: the writer's only real caller.
 *
 * Lives here rather than in `call-with-failover.ts` so the provider layer
 * never imports harness code, and so the cost math has exactly one home.
 */
import { resolveInstanceSlug, type ServerBind, } from "../config/state-dir";
import { appendExecLog, } from "./exec-log";
import { getGitContext, LOG_PID, newRunId, } from "./run-context";
import type { HarnessResult, HarnessRunRecord, HarnessTaskType, HarnessTier, } from "./types";

/** Token usage reported by a provider response. */
export interface ExecUsage {
  promptTokens: number;
  completionTokens: number;
}

/** What the egress seam knows about one finished call. */
export interface ExecRunInput {
  taskType: HarnessTaskType;
  model: string;
  runMs: number;
  result: HarnessResult;
  usage?: ExecUsage;
  error?: string | null;
  /** Tools the call was offered. */
  tools?: string[];
  /** Pattern that produced the call; empty means "none". */
  pattern?: string;
  patternDetail?: string;
  /** What was being done, in human terms. */
  task?: string;
  /** Set when the failure is a missing capability, not a provider fault. */
  toolingGap?: string | null;
  /** USD per 1k tokens, when the provider declares it. */
  costPer1kTokens?: number;
  /** Free-form note about the outcome. */
  msg?: string | null;
  /**
   * Correlation id of the user turn this call belongs to. Every tool round of
   * one turn passes the same value. Omitted when the dispatch site has no turn
   * in scope; the record then carries null, never a fabricated id.
   */
  turnId?: string | null;
  /**
   * External-harness profile name when the call went through an ACP profile
   * (e.g. the omp adapter). Null/omitted for internal provider dispatches.
   */
  profile?: string | null;
  /** Harness flavor configured for the profile at write time. */
  flavor?: string | null;
  /** Harness tier of the selected profile model (`good`/`fast`). */
  tier?: HarnessTier | null;
  /** ACP session id of the turn, when the harness reported one. */
  acpSessionId?: string | null;
  /**
   * Instance slug override. Omitted means "this instance": the record is
   * stamped at build time (null when the slug is undeterminable).
   */
  instanceId?: string | null;
  /**
   * Canonical worktree ref from the resolved turn. When present the record's
   * `branch` is this ref, so a worktree run is not misattributed to the
   * boot checkout's branch. Omitted keeps boot git context.
   */
  worktreeRef?: string | null;
}

/**
 * This instance's slug for a new record. Null when it cannot be determined
 * (ephemeral port 0 without an explicit instance). Never throws: the
 * recorder is fire-and-forget and must not break the egress call it logs.
 * @param server - effective server bind (config.server); bind-aware like the
 *   DB path, so a config-file port stamps its own slug instead of "default".
 *   Omitted means env-only, matching the pre-bind behavior.
 * @returns the slug, or null when slug resolution throws.
 */
function currentInstanceId(server?: ServerBind,): string | null {
  try {
    return resolveInstanceSlug(process.env, server,);
  } catch {
    return null;
  }
}

/**
 * Cost in USD, or null when the provider declares no price.
 *
 * No price table is invented: a provider that does not publish
 * `costPer1kTokens` yields null, which means "unknown" and is never treated as
 * "free".
 * @param input - the run, for its price and token counts
 * @returns USD rounded to 6dp, or null when unpriced or the token count is negative.
 */
export function computeCostUsd(input: ExecRunInput,): number | null {
  const rate = input.costPer1kTokens;
  if (rate === undefined || !Number.isFinite(rate,) || rate < 0) { return null; }
  if (input.usage === undefined) { return null; }
  // Providers report -1 for "usage unavailable" on a failed call — the exact
  // case this log exists to capture. A negative count is unknown, not a rebate.
  const tokens = input.usage.promptTokens + input.usage.completionTokens;
  if (!Number.isFinite(tokens,) || tokens < 0) { return null; }
  return Math.round(rate * (tokens / 1000) * 1_000_000,) / 1_000_000;
}

/**
 * A provider's token count, floored at 0 and coerced to 0 when unusable.
 *
 * `-1` is the common "usage unavailable" sentinel on a failed call, and
 * NaN/Infinity are the other way a bad adapter reports it. All three mean
 * "unknown", which the rollup can only carry as 0.
 * @param v - the raw count from the provider, or undefined when unreported
 * @returns a finite, non-negative count.
 */
function tokenCount(v: number | undefined,): number {
  return typeof v === "number" && Number.isFinite(v,) ? Math.max(0, v,) : 0;
}

/**
 * Build the run record for one finished egress call.
 * @param input - what the seam observed
 * @param server - effective server bind (config.server); forwarded to the
 *   slug resolution so the stamp agrees with the DB path. Omitted preserves
 *   the env-only behavior.
 * @returns The record, ready for `appendExecLog`.
 */
export function buildRunRecord(input: ExecRunInput, server?: ServerBind,): HarnessRunRecord {
  const { branch: bootBranch, gitSha, } = getGitContext();
  const branch = input.worktreeRef ?? bootBranch;
  const tools = input.tools ?? [];
  return {
    runId: newRunId(),
    ts: new Date().toISOString(),
    runMs: input.runMs,
    task: input.task ?? input.taskType,
    taskType: input.taskType,
    model: input.model,
    tools,
    toolCount: tools.length,
    pattern: input.pattern ?? "none",
    patternDetail: input.patternDetail ?? "",
    result: input.result,
    error: input.error ?? null,
    toolingGap: input.toolingGap ?? null,
    costUsd: computeCostUsd(input,),
    // Clamped for the same reason the cost is nulled: a -1 sentinel must not
    // reach the rollup as a negative count. `Math.max(0, NaN)` is NaN, so the
    // finiteness check has to come first — otherwise a NaN usage number
    // serializes to `null` in the API and breaks the `Type.Number()` contract.
    tokensIn: tokenCount(input.usage?.promptTokens,),
    tokensOut: tokenCount(input.usage?.completionTokens,),
    branch,
    worktreeRef: input.worktreeRef ?? null,
    gitSha,
    pid: LOG_PID,
    msg: input.msg ?? null,
    turnId: input.turnId ?? null,
    profile: input.profile ?? null,
    flavor: input.flavor ?? null,
    tier: input.tier ?? null,
    acpSessionId: input.acpSessionId ?? null,
    instanceId: input.instanceId ?? currentInstanceId(server,),
  };
}

/**
 * Record one finished call. Fire-and-forget: `appendExecLog` never throws and
 * this wrapper must not start one.
 * @param input - what the egress seam observed
 * @param server - effective server bind (config.server); forwarded to the
 *   slug resolution. Omitted preserves the env-only behavior.
 * @returns nothing
 */
export function recordExecRun(input: ExecRunInput, server?: ServerBind,): void {
  appendExecLog(buildRunRecord(input, server,),);
}
