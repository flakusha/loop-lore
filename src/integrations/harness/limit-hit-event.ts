// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Typed limit-hit event for provider failover / harness routing.
 *
 * Pure and instance-free: a sink is injected per call, so nothing is global
 * and a caller that injects nothing emits nothing. Only metadata crosses this
 * boundary — the error message, request messages and wire payload never do.
 */

import { parseExpiryMs, toDate, } from "../../utils/date";

/** Closed set of limit failures worth reporting. */
export type LimitHitReason = "429" | "quota" | "rpm" | "token-cap";

/** One limit hit. All fields are metadata; no prompt text or credentials. */
export interface LimitHitEvent {
  reason: LimitHitReason;
  provider: string;
  model: string;
  task: string;
  /** Correlation id of the user turn, when the dispatch site had one. */
  turnId?: string;
  /** ISO timestamp when the caller may retry, when the vendor supplied one. */
  resetAt?: string;
}

/** Default-off emitter seam: an undefined sink emits nothing. */
export type LimitHitSink = (event: LimitHitEvent,) => void;

/** Metadata the failover catch can read off a provider failure. */
export interface LimitHitErrorLike extends Error {
  statusCode?: number;
  reason?: string;
  code?: string;
  retryAfter?: number;
  resetAt?: string;
}

const REDACTED = "[redacted]";
const MAX_LABEL_LENGTH = 200;
// Prompt text (newlines / JSON wire bodies) and credentials never belong in
// an event. Conservative: any field failing the check is replaced, never
// emitted as-is.
const UNSAFE = /[\r\n{}]|api[_-]?key|authorization|bearer|sk-[a-z0-9_-]{8,}|"messages"\s*:/i;

/**
 * Guard every metadata field before it reaches a sink. Five call sites need
 * the same redaction behavior, so this is one rule rather than five.
 * @param value - one field value
 * @returns the value, or the redaction marker when it is unsafe
 */
function safeMetadata(value: string,): string {
  return value.length <= MAX_LABEL_LENGTH && !UNSAFE.test(value,) ? value : REDACTED;
}

/**
 * Classify a caught provider failure into the closed reason union.
 * @param error - the failure; unknown at the catch site
 * @returns a limit reason, or undefined for a generic failure
 */
export function classifyLimitHit(error: unknown,): LimitHitReason | undefined {
  if (!(error instanceof Error)) { return undefined; }
  const err = error as LimitHitErrorLike;
  if (err.statusCode === 429) { return "429"; }
  const reason = err.reason ?? err.code;
  if (reason === "quota") { return "quota"; }
  if (reason === "rpm") { return "rpm"; }
  // The ledger calls the daily token cap `tokensPerDay`; the event vocabulary
  // names the limit, not its window.
  if (reason === "token-cap" || reason === "tokensPerDay") { return "token-cap"; }
  return undefined;
}

/**
 * Read the reset time from vendor-supplied metadata, never from the message.
 * @param error - the failure; unknown at the catch site
 * @returns an ISO reset timestamp when one is available
 */
export function limitHitResetAt(error: unknown,): string | undefined {
  if (!(error instanceof Error)) { return undefined; }
  const err = error as LimitHitErrorLike;
  if (typeof err.resetAt === "string" && parseExpiryMs(err.resetAt,) !== null) {
    return err.resetAt;
  }

  if (typeof err.retryAfter === "number" && Number.isFinite(err.retryAfter,) && err.retryAfter >= 0) {
    return toDate(Date.now() + err.retryAfter * 1000,).toISOString();
  }

  return undefined;
}

/**
 * Emit a redacted event only when a sink was injected for this call.
 * @param sink - the per-call sink, or undefined when emission is off
 * @param event - the metadata to report; never the error body
 */
export function emitLimitHit(sink: LimitHitSink | undefined, event: LimitHitEvent,): void {
  if (sink === undefined) { return; }
  const clean: LimitHitEvent = {
    reason: event.reason,
    provider: safeMetadata(event.provider,),
    model: safeMetadata(event.model,),
    task: safeMetadata(event.task,),
  };

  if (event.turnId !== undefined) { clean.turnId = safeMetadata(event.turnId,); }
  if (event.resetAt !== undefined) { clean.resetAt = safeMetadata(event.resetAt,); }
  sink(clean,);
}
