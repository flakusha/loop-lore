// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Free-tier ToS admission gate (TASK-model-level-free-tier-restriction-gate).
 *
 * A zero-cost model advertised by a client-restricted vendor (OpenCode Zen's
 * `opencode/...` ids require the OpenCode client) may run only after an admin
 * acknowledged THAT flavor/model/version combination. The free fact comes
 * from the live resolver: `false` (known paid) and `null` (unknown) keep
 * today's behavior. Pure: no I/O, no credentials, no prompt text.
 */

/** Stable acknowledgement schema version; bump when the ack key changes. */
export const FREE_TIER_TOS_VERSION = 1;

/** Machine-readable denial reason for an unacknowledged free id. */
export const FREE_TIER_UNACKNOWLEDGED = "free_tier_unacknowledged";

/** Denial reasons this gate can produce. */
export type FreeTierTosDenyReason = typeof FREE_TIER_UNACKNOWLEDGED;

/** One admin acknowledgement: exactly one flavor/model/version triple. */
export interface FreeTierTosAck {
  version: number;
  flavor: string;
  model: string;
}

/** Discriminated verdict — the selector pushes a skip only when denied. */
export type FreeTierTosVerdict =
  | { admitted: true }
  | { admitted: false; reason: FreeTierTosDenyReason };

/** Pure inputs for {@link evaluateFreeTierTos}. */
export interface FreeTierTosInput {
  flavor: string;
  model: string;
  version: number;
  /** `true` known free, `false` known paid, `null` unknown. */
  free: boolean | null;
  /** The ack resolved for this exact triple, or null when none is stored. */
  ack: FreeTierTosAck | null | undefined;
}

/**
 * The `system_config` key component for one ack. Single source of truth for
 * the save path and the admission path.
 * @param input - flavor, model and schema version
 * @returns the composite key.
 */
export function freeTierAckKey(input: {
  flavor: string;
  model: string;
  version: number;
},): string {
  return `${input.version}:${input.flavor}:${input.model}`;
}

// TODO(operator, 2026-12-05): unify this ack gate with the other harness ToS
// confirmations once all e2e confirmations pass — harnesses differ.

/**
 * Decide whether a free id may run. Paid/unknown ids are always admitted; a
 * free id needs an ack whose version, flavor AND model all match.
 * @param input - candidate identity, live free fact and stored ack
 * @returns admitted, or denied with `free_tier_unacknowledged`.
 */
export function evaluateFreeTierTos(input: FreeTierTosInput,): FreeTierTosVerdict {
  const { flavor, model, version, free, ack, } = input;
  if (free !== true) { return { admitted: true, }; }

  return ack?.version === version && ack.flavor === flavor && ack.model === model
    ? { admitted: true, }
    : { admitted: false, reason: FREE_TIER_UNACKNOWLEDGED, };
}
