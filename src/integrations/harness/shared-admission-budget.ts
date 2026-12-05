// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One process-wide admission ceiling shared by harness turns, agent worktree
 * slots, and local backends. The singleton is intentional: the operator sets
 * ONE number; tests inject isolated instances instead of touching it.
 *
 * Disabled (no positive ceiling) hands out inert leases, so each domain's
 * existing serialization and per-domain caps behave exactly as before.
 */

// TODO(operator, 2026-12-05): sd.cpp/ComfyUI membership needs an authoritative GPU
// ledger; queue.kinds still has no live occupancy signal, so no per-kind ceiling is added.

/** Operator env knob; absent or non-positive disables the shared ceiling. */
export const SHARED_ADMISSION_CEILING_ENV = "LOOP_LORE_SHARED_ADMISSION_CEILING";

/** A held admission slot. `release` is idempotent. */
export interface AdmissionLease {
  release(): void;
}

/** The shared budget. All numbers are process-wide. */
export interface SharedAdmissionBudget {
  /** The operator ceiling, or undefined when disabled. */
  readonly ceiling: number | undefined;
  /** Slots currently held across all three domains. */
  readonly inUse: number;
  /** Take a slot, or null when the ceiling is reached. */
  tryAcquire(): AdmissionLease | null;
}

const inertLease: AdmissionLease = { release(): void {/* disabled budget has nothing to release */}, };

/**
 * Build an isolated budget. Tests use this; production uses the singleton.
 * @param ceiling - positive operator ceiling, or undefined/0 to disable
 * @returns a fresh budget.
 */
export function createSharedAdmissionBudget(ceiling?: number,): SharedAdmissionBudget {
  const limit = ceiling !== undefined && Number.isFinite(ceiling,) && ceiling > 0
    ? Math.floor(ceiling,)
    : undefined;

  let inUse = 0;

  return {
    get ceiling() {
      return limit;
    },
    get inUse() {
      return inUse;
    },
    tryAcquire() {
      if (limit === undefined) { return inertLease; }
      if (inUse >= limit) { return null; }
      inUse++;
      let held = true;
      return {
        release(): void {
          if (!held) { return; }
          held = false;
          inUse--;
        },
      };
    },
  };
}

/**
 * Read the operator ceiling from the environment.
 * @returns the positive integer ceiling, or undefined when disabled.
 */
function envCeiling(): number | undefined {
  const raw = process.env[SHARED_ADMISSION_CEILING_ENV];
  if (raw === undefined || raw === "") { return undefined; }
  const value = Number(raw,);
  return Number.isFinite(value,) && value > 0 ? Math.floor(value,) : undefined;
}

let shared: SharedAdmissionBudget | undefined;

/**
 * The process-wide budget, created once from the operator env ceiling.
 * @returns the shared budget.
 */
export function sharedAdmissionBudget(): SharedAdmissionBudget {
  shared ??= createSharedAdmissionBudget(envCeiling(),);
  return shared;
}

/** Reset the singleton. Dev/test only. */
export function resetSharedAdmissionBudget(): void {
  shared = undefined;
}
