// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Grid ↔ world coordinate transform shared by the canvas renderer, canvas
 * click/zone resolution and any server-side zone lookup.
 *
 * World coordinates are map tiles (`map_zones.x/y`, `locations.coord_x/y`);
 * canvas coordinates are integer grid cells. A bound state carries
 * `originX`/`originY`/`cellSize`; every malformed binding fails closed to
 * `null`, which callers read as "no map binding" (today bare-cell grid).
 * @module game-state/grid-transform
 */

/** A validated grid -> world binding. */
export interface GridTransform {
  /** World X of grid cell 0. */
  originX: number;
  /** World Y of grid cell 0. */
  originY: number;
  /** World units per grid cell; strictly positive. */
  cellSize: number;
}

/** Untrusted transform fields as they arrive in state JSON. */
export interface GridTransformInput {
  originX?: unknown;
  originY?: unknown;
  cellSize?: unknown;
}

/**
 * Validate a transform binding. Fails closed (null) on a missing, non-finite
 * or non-numeric origin, or a non-finite / non-positive cell size.
 * @param input - raw originX/originY/cellSize fields, or null/undefined
 * @returns the transform, or null when the binding is unusable
 */
export function parseGridTransform(
  input: GridTransformInput | null | undefined,
): GridTransform | null {
  if (!input) { return null; }
  const { originX, originY, cellSize, } = input;
  if (
    typeof originX !== "number" || !Number.isFinite(originX,) ||
    typeof originY !== "number" || !Number.isFinite(originY,) ||
    typeof cellSize !== "number" || !Number.isFinite(cellSize,) || cellSize <= 0
  ) {
    return null;
  }

  return { originX, originY, cellSize, };
}

/**
 * World -> cell: (world - origin) / cellSize, unrounded (the renderer draws
 * fractional rectangles; cell lookups floor the result).
 * @param transform - validated binding
 * @param worldX - world X (map tiles)
 * @param worldY - world Y (map tiles)
 * @returns fractional grid cell coordinates
 */
export function worldToCell(
  transform: GridTransform,
  worldX: number,
  worldY: number,
): { x: number; y: number } {
  return {
    x: (worldX - transform.originX) / transform.cellSize,
    y: (worldY - transform.originY) / transform.cellSize,
  };
}

/**
 * Cell -> world: the exact inverse of worldToCell.
 * @param transform - validated binding
 * @param cellX - grid cell X
 * @param cellY - grid cell Y
 * @returns world coordinates (map tiles)
 */
export function cellToWorld(
  transform: GridTransform,
  cellX: number,
  cellY: number,
): { x: number; y: number } {
  return {
    x: transform.originX + cellX * transform.cellSize,
    y: transform.originY + cellY * transform.cellSize,
  };
}
