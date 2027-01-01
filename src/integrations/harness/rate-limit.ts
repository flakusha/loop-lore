// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure harness rate-limit classifier for queue retry decisions.
 *
 * Only classified rate-limit/quota/rpm/token-cap failures are retryable.
 * Everything else (auth/role/alias/budget/prompt-injection/cancel/unknown)
 * stays terminal so queue retry never masks real failures.
 */

import { asError, } from "../../utils";
import { HarnessAcpError, } from "./adapter-types";
import { HarnessDispatchError, } from "./dispatch";
import { classifyLimitHit, type LimitHitReason, limitHitResetAt, } from "./limit-hit-event";

/** Why a rate-limit retry was considered safe. */
export type HarnessRateLimitReason = "rate_limited" | "quota_exhausted" | "rpm_exceeded" | "token_cap_exceeded";

/** Classified retryable rate limit. */
export interface RetryableHarnessRateLimit {
  retryable: true;
  reason: HarnessRateLimitReason;
  /** Vendor reset time when known (ISO), else null. */
  resetAt: string | null;
}

/** Not a retryable rate limit. */
export interface NonRetryableHarnessRateLimit {
  retryable: false;
  reason?: "proven_side_effects" | "non_rate_limit";
}

/** Queue retry classification result. */
export type HarnessRateLimitClassification = RetryableHarnessRateLimit | NonRetryableHarnessRateLimit;

const REASON_BY_HIT: Record<LimitHitReason, HarnessRateLimitReason> = {
  "429": "rate_limited",
  "quota": "quota_exhausted",
  "rpm": "rpm_exceeded",
  "token-cap": "token_cap_exceeded",
};

const RETRYABLE_MESSAGE =
  /(?:\b429\b|rate[ _-]?limit|too many requests|quota|rpm|tokens? per (?:day|minute)|token cap)/i;

const NON_RETRYABLE_MESSAGE =
  /(?:budget exceeded|session budget|provider budget|prompt injection|role_denied|auth[_ -]?required|not allowed|alias_denied|profile_unknown|harness_disabled|cancelled|interrupted|deadline)/i;

/**
 * True when the error already proved side effects (tool call/result observed).
 * Retrying such a turn can duplicate real work.
 * @param error - caught failure
 * @returns whether side effects were proven
 */
export function hasProvenSideEffects(error: unknown,): boolean {
  if (!(error instanceof HarnessAcpError)) { return false; }
  const sideEffects = error.sideEffects;
  return (sideEffects?.toolCalls ?? 0) > 0 || (sideEffects?.toolResults ?? 0) > 0;
}

/**
 * Walk cause chain so wrapped dispatch errors still expose provider metadata.
 * @param error - caught failure
 * @returns errors from outermost to innermost cause
 */
function errorChain(error: unknown,): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current !== undefined && current !== null && !seen.has(current,)) {
    chain.push(current,);
    seen.add(current,);
    current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : undefined;
  }

  return chain;
}

/**
 * Classify a harness turn failure for bounded rate-limit retry.
 * @param error - caught failure from dispatch/queue execution
 * @returns retryable classification with reset metadata, or non-retryable
 */
export function classifyHarnessRateLimit(error: unknown,): HarnessRateLimitClassification {
  const chain = errorChain(error,);
  if (chain.some((entry,) => hasProvenSideEffects(entry,))) {
    return { retryable: false, reason: "proven_side_effects", };
  }

  // Explicit non-retryable dispatch codes stay terminal even if text is noisy.
  for (const entry of chain) {
    if (entry instanceof HarnessDispatchError) {
      if (
        entry.code === "role_denied" || entry.code === "prompt_injection_blocked" ||
        entry.code === "profile_unknown" || entry.code === "harness_disabled" ||
        entry.code === "budget_exceeded" || entry.code === "auth_required"
      ) {
        return { retryable: false, reason: "non_rate_limit", };
      }
    }
  }

  for (const entry of chain) {
    const reason = classifyLimitHit(entry,);
    if (reason !== undefined) {
      return { retryable: true, reason: REASON_BY_HIT[reason], resetAt: limitHitResetAt(entry,) ?? null, };
    }
  }

  // Fallback for provider errors that carry message-only 429/rate-limit markers.
  // Conservative: reject obvious non-rate-limit failures first.
  const message = asError(error,).message;
  if (NON_RETRYABLE_MESSAGE.test(message,)) {
    return { retryable: false, reason: "non_rate_limit", };
  }

  if (RETRYABLE_MESSAGE.test(message,)) {
    // No structured reset metadata available.
    return { retryable: true, reason: "rate_limited", resetAt: null, };
  }

  return { retryable: false, reason: "non_rate_limit", };
}
