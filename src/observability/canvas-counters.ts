// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Process-local counters behind the opt-in `/metrics` canvas/world families.
 *
 * Both label values come from fixed allowlists: a world id, chat id, prompt
 * or payload can never reach the exposition. Unknown event types fold into
 * `other`, so a new producer cannot grow the label cardinality.
 * @module observability/canvas-counters
 */

/** Game-state block outcomes — a block found in narration is stored or dropped. */
export const GAME_STATE_RESULTS = ["stored", "dropped",] as const;

/** Event types emitted by the current world producers, plus the fallback. */
const WORLD_EVENT_LABELS = [
  "location:discovered",
  "trade:route",
  "transport:arrived",
  "transport:departed",
  "conditions:changed",
  "resource:extracted",
  "other",
] as const;

/** Fallback label for an event type outside the allowlist. */
const OTHER = "other";

const gameStateBlocks = new Map<string, number>();
const worldEvents = new Map<string, number>();

/** @param store - live counter store; @param label - allowlisted label. */
function bump(store: Map<string, number>, label: string,): void {
  store.set(label, (store.get(label,) ?? 0) + 1,);
}

/**
 * Count one game-state block outcome.
 * @param result - fixed outcome label, never caller-supplied text
 */
export function recordGameStateBlock(result: typeof GAME_STATE_RESULTS[number],): void {
  bump(gameStateBlocks, result,);
}

/**
 * Count one appended world event under an allowlisted `event_type`.
 * @param eventType - the producer's event type; unknown values become `other`
 */
export function recordWorldEvent(eventType: string,): void {
  bump(worldEvents, WORLD_EVENT_LABELS.includes(eventType as typeof WORLD_EVENT_LABELS[number],) ? eventType : OTHER,);
}

/**
 * Counter samples for the game-state family, including zero-valued labels.
 * @returns label/value pairs in fixed order
 */
export function gameStateBlockSamples(): Array<[string, number,]> {
  return GAME_STATE_RESULTS.map((label,) => [label, gameStateBlocks.get(label,) ?? 0,]);
}

/**
 * Counter samples for the world-event family, including zero-valued labels.
 * @returns label/value pairs in fixed order
 */
export function worldEventSamples(): Array<[string, number,]> {
  return WORLD_EVENT_LABELS.map((label,) => [label, worldEvents.get(label,) ?? 0,]);
}

/** Test-only seam: clear the process-local counters. */
export function resetCanvasCounters(): void {
  gameStateBlocks.clear();
  worldEvents.clear();
}
