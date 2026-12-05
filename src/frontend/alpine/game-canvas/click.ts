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
 * Resolve a click against the rendered grid.
 * @param state - scene payload being rendered
 * @param canvas - canvas the click landed on
 * @param cell - rendered cell size in CSS px
 * @param event - pointer event
 * @returns the hit token (or null) and the clicked cell
 */
export function resolveClick(
  state: GameStateBody["state"],
  canvas: HTMLCanvasElement,
  cell: number,
  event: MouseEvent,
): ClickResolution {
  const rect = canvas.getBoundingClientRect();
  // Clamp to the same rendered bounds as the render pass.
  const cols = Math.min(state.grid.width, MAX_RENDER_CELLS,);
  const rows = Math.min(state.grid.height, MAX_RENDER_CELLS,);
  const borders = canvasBorders(canvas,);
  // The canvas may be CSS-scaled (max-width: 100%); map the click into
  // the drawn CSS-pixel space before measuring the distance to a token.
  const contentWidth = canvas.clientWidth || rect.width;
  const contentHeight = canvas.clientHeight || rect.height;
  const scaleX = contentWidth > 0 ? (cols * cell) / contentWidth : 1;
  const scaleY = contentHeight > 0 ? (rows * cell) / contentHeight : 1;
  const px = (event.clientX - rect.left - borders.left) * scaleX;
  const py = (event.clientY - rect.top - borders.top) * scaleY;
  // Nearest token whose center lies within half a cell of the click.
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
