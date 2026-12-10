// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { persistState, } from "./state";
import type { TurnManagerHost, } from "./types";

/**
 * Request regeneration of a failed turn
 * @param host
 * @param turnId
 * @param reason
 * @throws {Error}
 * @returns {Promise<boolean>}
 */
export async function requestRegeneration(
  host: TurnManagerHost,
  turnId: string,
  reason: string,
): Promise<boolean> {
  if (!host.state) { throw new Error("TurnManager not initialized",); }

  // `persistState` re-reads the committed row and REPLACES `host.state` with
  // a fresh object before running the mutation, so the state is only ever
  // changed through the mutation that gets persisted. A pre-mutation here
  // was dead code — and, when the write could not land, it left the
  // in-memory state claiming a regeneration that no row carried.
  //
  // The cap check must live INSIDE the mutation, recomputed from the fresh
  // committed state on every CAS retry: closing over a pre-read attempt
  // let two concurrent calls both pass the cap and both be granted.
  // `granted` is rewritten by each mutation run, so it reflects the run
  // whose write actually landed.
  let granted = false;
  await persistState(host, (state,) => {
    const currentAttempt = state.pendingRegeneration?.attempt ?? 0;
    if (currentAttempt >= host.maxRegenerations) {
      granted = false;
      return;
    }

    granted = true;
    state.pendingRegeneration = { turnId, attempt: currentAttempt + 1, reason, };
  },);

  return granted;
}

/**
 * Clear pending regeneration (accepted)
 * @param host
 * @returns {Promise<void>}
 */
export async function clearRegeneration(host: TurnManagerHost,): Promise<void> {
  if (!host.state) { return; }
  await persistState(host, (state,) => {
    state.pendingRegeneration = null;
  },);
}

/**
 * Pause turn generation
 * @param host
 * @throws {Error}
 * @returns {Promise<void>}
 */
export async function pause(host: TurnManagerHost,): Promise<void> {
  if (!host.state) { throw new Error("TurnManager not initialized",); }
  await persistState(host, (state,) => {
    state.isPaused = true;
  },);
}

/**
 * Resume turn generation
 * @param host
 * @throws {Error}
 * @returns {Promise<void>}
 */
export async function resume(host: TurnManagerHost,): Promise<void> {
  if (!host.state) { throw new Error("TurnManager not initialized",); }
  await persistState(host, (state,) => {
    state.isPaused = false;
  },);
}

/**
 * Reset turn counter (e.g., new scene)
 * @param host
 * @throws {Error}
 * @returns {Promise<void>}
 */
export async function resetTurnCounter(host: TurnManagerHost,): Promise<void> {
  if (!host.state) { throw new Error("TurnManager not initialized",); }
  await persistState(host, (state,) => {
    state.currentTurn = 0;
    state.currentActorId = null;
  },);
}
