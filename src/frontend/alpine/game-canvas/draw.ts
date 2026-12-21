// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Canvas drawing helpers for the game canvas component — pure functions
 * over a 2D context. Labels are drawn via fillText only.
 * @module frontend/alpine/game-canvas/draw
 */
import type { GridTransform, } from "../../../game-state/grid-transform";
import { worldToCell, } from "../../../game-state/grid-transform";
import type { CanvasZone, } from "./zones";

/** Entity token rendered on the grid. */
export interface GameCanvasEntity {
  id: string;
  name: string;
  kind: string;
  x: number;
  y: number;
  color?: string;
  label?: string;
}

/** Item marker rendered as a diamond on the grid. */
export interface GameCanvasItem {
  id: string;
  name: string;
  x: number;
  y: number;
}

/** Latest-state API payload consumed by the canvas. */
export interface GameStateBody {
  messageId?: string;
  createdAt?: string;
  state: {
    grid: { width: number; height: number };
    entities: GameCanvasEntity[];
    items?: GameCanvasItem[];
    caption?: string;
    /** Optional grid -> world binding (see game-state/grid-transform). */
    mapId?: string;
    originX?: number;
    originY?: number;
    cellSize?: number;
  };
  analysis: {
    movements: { entityId: string; from: { x: number; y: number }; to: { x: number; y: number } }[];
    added: string[];
    removed: string[];
    caption?: string;
  };
}

/** Zone rectangles plus the transform that maps them onto grid cells. */
export interface DrawZoneLayer {
  zones: CanvasZone[];
  transform: GridTransform;
}

/** Fill color fallback for entity kinds without a palette entry. */
const DEFAULT_COLOR = "#9ca3af";

export const KIND_COLORS: Record<string, string> = {
  pc: "#3b82f6",
  npc: "#22c55e",
  enemy: "#ef4444",
  object: "#9ca3af",
};

/**
 * Size the backing store to `cssWidth` x `cssHeight` CSS pixels scaled by
 * `dpr` and reset the transform so drawing stays in CSS pixel space.
 * @param canvas - target canvas element
 * @param ctx - 2D context of `canvas`
 * @param cssWidth - layout width in CSS px
 * @param cssHeight - layout height in CSS px
 * @param dpr - device pixel ratio (1 = no scaling)
 * @returns nothing
 */
function sizeBackingStore(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  cssWidth: number,
  cssHeight: number,
  dpr: number,
): void {
  // Writing width/height resets the context state - the transform follows.
  canvas.width = Math.max(1, Math.round(cssWidth * dpr,),);
  canvas.height = Math.max(1, Math.round(cssHeight * dpr,),);
  // content-box: the CSS width is the drawing surface, so the bitmap maps
  // onto it 1:1 (a border-box canvas would resample it by the border width).
  canvas.style.boxSizing = "content-box";
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  // Derive the scale from the real backing store so a rounded pixel size
  // never resamples the drawing.
  ctx.setTransform(canvas.width / cssWidth, 0, 0, canvas.height / cssHeight, 0, 0,);
}

/**
 * Draw the empty/absent-state placeholder (no grid).
 * @param canvas - target canvas element
 * @param ctx - 2D context of `canvas`
 * @param dpr - device pixel ratio (1 = no scaling)
 * @param maxWidth - widest the placeholder may be, in CSS px
 * @param message - text shown in place of the grid
 * @returns nothing
 */
export function drawPlaceholder(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  dpr: number,
  maxWidth = 320,
  message = "No scene state yet",
): void {
  const cssWidth = Math.max(1, Math.min(320, maxWidth,),);
  const cssHeight = 120;
  sizeBackingStore(canvas, ctx, cssWidth, cssHeight, dpr,);
  ctx.clearRect(0, 0, cssWidth, cssHeight,);
  ctx.fillStyle = "#9ca3af";
  ctx.font = "13px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(message, cssWidth / 2, cssHeight / 2,);
}

/**
 * Draw the zone rectangles BEHIND the tokens: each zone rectangle is mapped
 * from map-tile coordinates onto grid cells through the shared transform and
 * clipped to the rendered grid.
 * @param ctx - 2D context of the canvas to draw onto
 * @param layer - zone rectangles plus their grid -> world transform
 * @param cols - rendered column count
 * @param rows - rendered row count
 * @param cell - rendered cell size in CSS px
 * @returns nothing
 */
function drawZones(
  ctx: CanvasRenderingContext2D,
  layer: DrawZoneLayer,
  cols: number,
  rows: number,
  cell: number,
): void {
  for (const zone of layer.zones) {
    const topLeft = worldToCell(layer.transform, zone.x, zone.y,);
    const bottomRight = worldToCell(layer.transform, zone.x + zone.width, zone.y + zone.height,);
    const x0 = Math.max(topLeft.x, 0,) * cell;
    const y0 = Math.max(topLeft.y, 0,) * cell;
    const x1 = Math.min(bottomRight.x, cols,) * cell;
    const y1 = Math.min(bottomRight.y, rows,) * cell;
    // Wholly outside the rendered grid: nothing to paint.
    if (x1 <= x0 || y1 <= y0) { continue; }
    ctx.fillStyle = "rgba(59, 130, 246, 0.12)";
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0,);
    ctx.strokeStyle = "#93c5fd";
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1,);
    ctx.fillStyle = "#1d4ed8";
    ctx.font = "10px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText((zone.name || zone.id).slice(0, 24,), x0 + 4, y0 + 12,);
  }
}

/**
 * Draw the full scene: grid lines, zone rectangles, item diamonds, entity tokens with
 * fillText labels, optional caption. All coordinates are CSS pixels.
 * @param ctx - 2D context of the canvas to draw onto
 * @param state - scene payload to render
 * @param cols - rendered column count (grid width, clamped)
 * @param rows - rendered row count (grid height, clamped)
 * @param cell - rendered cell size in CSS px
 * @param selectedId - id of the selected entity, or null
 * @param dpr - device pixel ratio (1 = no scaling)
 * @param layer - optional zone layer drawn behind the tokens
 * @param tileImage - optional loaded map tile drawn below grid and zones
 * @returns nothing
 */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  state: GameStateBody["state"],
  cols: number,
  rows: number,
  cell: number,
  selectedId: string | null,
  dpr: number,
  layer?: DrawZoneLayer,
  tileImage?: CanvasImageSource | null,
): void {
  const { entities, items, caption, } = state;
  const canvas = ctx.canvas;
  const cssWidth = cols * cell;
  const cssHeight = rows * cell;
  sizeBackingStore(canvas, ctx, cssWidth, cssHeight, dpr,);
  ctx.clearRect(0, 0, cssWidth, cssHeight,);
  if (tileImage) { ctx.drawImage(tileImage, 0, 0, cssWidth, cssHeight,); }

  // Grid lines.
  ctx.strokeStyle = "#e5e7eb";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= cols; i++) {
    ctx.moveTo(i * cell + 0.5, 0,);
    ctx.lineTo(i * cell + 0.5, cssHeight,);
  }

  for (let j = 0; j <= rows; j++) {
    ctx.moveTo(0, j * cell + 0.5,);
    ctx.lineTo(cssWidth, j * cell + 0.5,);
  }

  ctx.stroke();

  // Zones first: rectangles sit behind items and tokens.
  if (layer) { drawZones(ctx, layer, cols, rows, cell,); }

  // Items: small diamond markers.
  ctx.fillStyle = "#f59e0b";
  for (const item of items ?? []) {
    const ix = Math.min(Math.max(item.x, 0,), cols - 1,);
    const iy = Math.min(Math.max(item.y, 0,), rows - 1,);
    const px = (ix + 0.5) * cell;
    const py = (iy + 0.5) * cell;
    const r = Math.max(cell * 0.18, 3,);
    ctx.beginPath();
    ctx.moveTo(px, py - r,);
    ctx.lineTo(px + r, py,);
    ctx.lineTo(px, py + r,);
    ctx.lineTo(px - r, py,);
    ctx.closePath();
    ctx.fill();
  }

  // Entity tokens: filled circle + 11px sans label, clamped into the grid.
  ctx.font = "11px sans-serif";
  ctx.textAlign = "center";
  for (const e of entities) {
    const ex = Math.min(Math.max(e.x, 0,), cols - 1,);
    const ey = Math.min(Math.max(e.y, 0,), rows - 1,);
    const px = (ex + 0.5) * cell;
    const py = (ey + 0.5) * cell;
    const r = Math.max(cell * 0.3, 5,);
    ctx.fillStyle = e.color || KIND_COLORS[e.kind] || DEFAULT_COLOR;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2,);
    ctx.fill();
    if (selectedId === e.id) {
      ctx.strokeStyle = "#111827";
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    ctx.fillStyle = "#111827";
    ctx.fillText((e.name || e.label || e.id).slice(0, 12,), px, py + r + 11,);
  }

  if (caption) {
    ctx.fillStyle = "#6b7280";
    ctx.textAlign = "left";
    ctx.fillText(caption.slice(0, 80,), 4, cssHeight - 4,);
  }
}
