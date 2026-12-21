// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Canvas render pass + layout measurement, split out of the Alpine component
 * so the component stays inside its size budget.
 */
import { parseGridTransform, } from "../../../game-state/grid-transform";
import { drawPlaceholder, drawScene, type GameStateBody, } from "./draw";
import type { CanvasZone, } from "./zones";

/** Widest/tallest grid the canvas renders; larger bound maps are explicit. */
export const MAX_RENDER_CELLS = 64;

/** Border widths of the canvas (zero outside a browser). */
export function canvasBorders(canvas: HTMLCanvasElement,): { left: number; right: number; top: number } {
  const computed = globalThis.getComputedStyle?.(canvas,);
  if (!computed) { return { left: 0, right: 0, top: 0, }; }
  return {
    left: Number.parseFloat(computed.borderLeftWidth,) || 0,
    right: Number.parseFloat(computed.borderRightWidth,) || 0,
    top: Number.parseFloat(computed.borderTopWidth,) || 0,
  };
}

/**
 * CSS width the grid may occupy: the chat column minus the canvas border
 * (the canvas is content-box sized, so the border sits outside the grid).
 * @param canvas - measured canvas
 * @param rootWidth - width of the Alpine root, when known
 * @returns usable width in CSS px
 */
export function containerWidth(canvas: HTMLCanvasElement, rootWidth?: number,): number {
  const parentWidth = canvas.parentElement?.clientWidth;
  const available = typeof parentWidth === "number" && parentWidth > 0
    ? parentWidth
    : typeof rootWidth === "number" && rootWidth > 0
    ? rootWidth
    : canvas.clientWidth;

  const borders = canvasBorders(canvas,);
  return Math.max(1, available - borders.left - borders.right,);
}

/** Everything one render pass needs. */
export interface RenderInput {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  payload: GameStateBody | null;
  zones: CanvasZone[];
  /** Loaded tile image drawn under zones; absent/null keeps the bare grid. */
  tileImage?: CanvasImageSource | null;
  selectedId: string | null;
  cell: number;
  dpr: number;
  maxWidth: number;
}

/**
 * Draw one frame: placeholder without state, an explicit unsupported state
 * for a bound grid past the render cap, else grid + zones + tokens.
 * @param input - render inputs
 * @returns nothing
 */
export function renderScene(input: RenderInput,): void {
  const { canvas, ctx, payload, zones, tileImage, selectedId, cell, dpr, maxWidth, } = input;
  if (!payload) {
    drawPlaceholder(canvas, ctx, dpr, maxWidth,);
    return;
  }

  const transform = parseGridTransform(payload.state,);
  // A bound map past the render cap would be silently clamped into a wrong
  // picture: show that state explicitly instead.
  if (
    transform &&
    (payload.state.grid.width > MAX_RENDER_CELLS || payload.state.grid.height > MAX_RENDER_CELLS)
  ) {
    drawPlaceholder(
      canvas,
      ctx,
      dpr,
      maxWidth,
      `Map too large for the canvas (max ${String(MAX_RENDER_CELLS,)} cells)`,
    );

    return;
  }

  const cols = Math.min(payload.state.grid.width, MAX_RENDER_CELLS,);
  const rows = Math.min(payload.state.grid.height, MAX_RENDER_CELLS,);
  drawScene(
    ctx,
    payload.state,
    cols,
    rows,
    cell,
    selectedId,
    dpr,
    transform ? { zones, transform, } : undefined,
    tileImage,
  );
}
