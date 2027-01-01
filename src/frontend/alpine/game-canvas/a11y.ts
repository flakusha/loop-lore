// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Keyboard + screen-reader helpers for the game canvas, split out so the
 * Alpine component stays inside its size budget.
 */
import type { GameCanvasEntity, GameStateBody, } from "./draw";

/** Clamp a grid coordinate to the rendered cell range (shared by both paths). */
export function clampCell(value: number, cells: number,): number {
  return Math.min(Math.max(value, 0,), cells - 1,);
}

/** Screen-reader description of a token. */
export function describeToken(entity: GameCanvasEntity, verb: string,): string {
  return `${verb} ${entity.name}, ${entity.kind}, at (${entity.x}, ${entity.y})`;
}

/** Screen-reader text for the latest diff analysis. */
export function describeAnalysis(analysis: GameStateBody["analysis"] | null,): string {
  if (!analysis) { return ""; }
  return `Moved: ${analysis.movements.length} · Added: ${analysis.added.length} · Removed: ${analysis.removed.length}`;
}
