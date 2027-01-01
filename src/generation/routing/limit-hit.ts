// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Metadata-only limit-hit event. One vocabulary for provider 429s and the
 * harness ledger's quota/rpm/token-cap denials; no prompt text ever rides it.
 */

import { getChildLogger, } from "../../logger";

/** Why a provider or profile refused a call for limit reasons. */
export type LimitHitReason =
  | "rate_limited"
  | "quota_exhausted"
  | "rpm_exceeded"
  | "token_cap_exceeded";

/** Structured, metadata-only record of one limit hit. */
export interface LimitHitEvent {
  /** Typed reason. */
  reason: LimitHitReason;
  /** Provider or harness flavor that reported the limit. */
  provider: string;
  /** Concrete `provider/model` the call was aimed at. */
  model: string;
  /** Routing task class — never a prompt excerpt. */
  task: string;
  /** Turn correlation id; absent when no turn is in scope. */
  turnId?: string;
  /** Epoch ms when the limit resets; null when unknown. */
  resetAtMs: number | null;
}

let enabled = false;

/**
 * Turn limit-hit warn lines on or off. Off by default; the boot flag is
 * `config.generation.routing.limitHitEvents`.
 * @param value - whether to emit
 */
export function setLimitHitEventsEnabled(value: boolean,): void {
  enabled = value;
}

/**
 * Map a usage-ledger verdict reason to the shared vocabulary.
 * @param reason - the ledger's denial reason
 * @returns the typed limit-hit reason
 */
export function limitHitReasonFromLedger(
  reason: "quota" | "rpm" | "tokensPerDay",
): "quota_exhausted" | "rpm_exceeded" | "token_cap_exceeded" {
  if (reason === "quota") { return "quota_exhausted"; }
  if (reason === "rpm") { return "rpm_exceeded"; }
  return "token_cap_exceeded";
}

/**
 * Emit one structured warn line when enabled. Fields are copied explicitly:
 * a caller cannot smuggle prompt text into the log through an extra property.
 * @param event - the metadata-only event
 */
export function emitLimitHit(event: LimitHitEvent,): void {
  if (!enabled) { return; }
  getChildLogger("harness-acp",)?.warn("harness limit hit", {
    reason: event.reason,
    provider: event.provider,
    model: event.model,
    task: event.task,
    turnId: event.turnId ?? null,
    resetAtMs: event.resetAtMs,
  },);
}
