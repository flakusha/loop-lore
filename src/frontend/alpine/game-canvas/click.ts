// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Canvas hit-testing: turns a pointer event into the token it hit (if any)
 * and the grid cell under the pointer.
 */
import type { GameCanvasEntity, GameStateBody, } from "./draw";
import { canvasBorders, MAX_RENDER_CELLS, } from "./render";

/** What one click resolved to locally. */
export interface ClickResolution {
  /** Nearest token within half a cell of the click, or null. */
  entity: GameCanvasEntity | null;
  /** Grid cell X (the token cell on a hit). */
  cellX: number;
  /** Grid cell Y (the token cell on a hit). */
  cellY: number;
}

/**
 * Map a pointer event into drawn CSS-pixel grid space (the canvas may be
 * CSS-scaled by max-width, so the drawn grid can be wider than the box).
 * @param state - scene payload being rendered
 * @param canvas - canvas the click landed on
 * @param cell - rendered cell size in CSS px
 * @param event - pointer event
 * @returns the point in drawn CSS-pixel space
 */
export function pointerToPixels(
  state: GameStateBody["state"],
  canvas: HTMLCanvasElement,
  cell: number,
  event: MouseEvent,
): { px: number; py: number } {
  const rect = canvas.getBoundingClientRect();
  // Clamp to the same rendered bounds as the render pass.
  const cols = Math.min(state.grid.width, MAX_RENDER_CELLS,);
  const rows = Math.min(state.grid.height, MAX_RENDER_CELLS,);
  const borders = canvasBorders(canvas,);
  const contentWidth = canvas.clientWidth || rect.width;
  const contentHeight = canvas.clientHeight || rect.height;
  const scaleX = contentWidth > 0 ? (cols * cell) / contentWidth : 1;
  const scaleY = contentHeight > 0 ? (rows * cell) / contentHeight : 1;
  return {
    px: (event.clientX - rect.left - borders.left) * scaleX,
    py: (event.clientY - rect.top - borders.top) * scaleY,
  };
}

/**
 * Resolve a drawn CSS-pixel point against the rendered grid. Pointer clicks
 * and keyboard activation both hit-test here, so neither path repeats it.
 * @param state - scene payload being rendered
 * @param px - drawn CSS-pixel x
 * @param py - drawn CSS-pixel y
 * @param cell - rendered cell size in CSS px
 * @returns the hit token (or null) and the clicked cell
 */
export function resolveAt(
  state: GameStateBody["state"],
  px: number,
  py: number,
  cell: number,
): ClickResolution {
  const cols = Math.min(state.grid.width, MAX_RENDER_CELLS,);
  const rows = Math.min(state.grid.height, MAX_RENDER_CELLS,);
  // Nearest token whose center lies within half a cell of the point.
  let best: GameCanvasEntity | null = null;
  let bestDist = Infinity;
  for (const e of state.entities) {
    const ex = Math.min(Math.max(e.x, 0,), cols - 1,);
    const ey = Math.min(Math.max(e.y, 0,), rows - 1,);
    const dist = Math.hypot((ex + 0.5) * cell - px, (ey + 0.5) * cell - py,);
    if (dist < cell / 2 && dist < bestDist) {
      bestDist = dist;
      best = e;
    }
  }

  return {
    entity: best,
    cellX: best ? best.x : Math.min(Math.max(Math.floor(px / cell,), 0,), cols - 1,),
    cellY: best ? best.y : Math.min(Math.max(Math.floor(py / cell,), 0,), rows - 1,),
  };
}
