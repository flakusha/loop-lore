// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure rig composition helpers.
 */

import type { RigManifestV1, RigPart, } from "./types";

export interface ResolvedRigPart {
  id: string;
  assetId: string;
  z: number;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
}

export interface ResolveRigOptions {
  pose?: string;
  expression?: string;
}

/**
 * Return parts in deterministic draw order (z asc, then original order).
 *
 * @param manifest - Validated rig manifest
 * @returns Parts sorted for back-to-front drawing
 */
export function sortRigPartsForDraw(manifest: RigManifestV1,): RigPart[] {
  return manifest.parts
    .map((part, index,) => ({ part, index, }))
    .sort((a, b,) => a.part.z - b.part.z || a.index - b.index)
    .map(({ part, },) => part);
}

/**
 * Resolve drawable rig parts for an optional pose/expression selection.
 *
 * Applies pose enabled/offsets, then expression overrides (visible, assetId, x, y).
 * Missing pose/expression names fall back to base manifest parts.
 *
 * @param manifest - Validated rig manifest
 * @param options - Optional pose/expression names
 * @returns Drawable parts in stable draw order
 */
export function resolveRigParts(
  manifest: RigManifestV1,
  options: ResolveRigOptions = {},
): ResolvedRigPart[] {
  const pose = options.pose ? manifest.poses?.[options.pose] : undefined;
  const expression = options.expression ? manifest.expressions?.[options.expression] : undefined;

  const resolved: { part: ResolvedRigPart; index: number; z: number }[] = [];
  for (let index = 0; index < manifest.parts.length; index++) {
    const src = manifest.parts[index];
    if (!src) { continue; }

    let enabled = src.enabled !== false;
    if (pose?.enabled && Object.hasOwn(pose.enabled, src.id,)) {
      enabled = pose.enabled[src.id] === true;
    }

    let x = src.x;
    let y = src.y;
    const offset = pose?.offsets?.[src.id];
    if (offset) {
      x += offset.x ?? 0;
      y += offset.y ?? 0;
    }

    let assetId = src.assetId;
    const override = expression?.[src.id];
    if (override) {
      if (override.visible !== undefined) { enabled = override.visible; }
      if (override.assetId !== undefined) { assetId = override.assetId; }
      if (override.x !== undefined) { x = override.x; }
      if (override.y !== undefined) { y = override.y; }
    }

    if (!enabled) { continue; }
    resolved.push({
      part: { id: src.id, assetId, z: src.z, x, y, anchorX: src.anchorX, anchorY: src.anchorY, },
      index,
      z: src.z,
    },);
  }

  resolved.sort((a, b,) => a.z - b.z || a.index - b.index);
  return resolved.map((entry,) => entry.part);
}
