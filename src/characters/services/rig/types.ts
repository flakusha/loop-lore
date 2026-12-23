// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Rig manifest (v1) — minimal kirie-style layered 2D avatar contract.
 *
 * Stored as a normal JSON asset and linked to an actor via asset_links.
 * Additive: static avatar paths remain the fallback.
 */

export const RIG_MANIFEST_VERSION = "rig-manifest/v1" as const;

export interface RigBaseSize {
  w: number;
  h: number;
}

export interface RigPart {
  id: string;
  assetId: string;
  z: number;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  enabled?: boolean;
}

export interface RigPose {
  enabled?: Record<string, boolean>;
  offsets?: Record<string, { x?: number; y?: number }>;
  [key: string]: unknown;
}

export interface RigExpressionLayerOverride {
  visible?: boolean;
  assetId?: string;
  x?: number;
  y?: number;
  [key: string]: unknown;
}

/** Map part id -> override for one named expression. */
export type RigExpression = Record<string, RigExpressionLayerOverride>;

export interface RigManifestV1 {
  version: typeof RIG_MANIFEST_VERSION;
  name?: string;
  baseSize: RigBaseSize;
  parts: RigPart[];
  poses?: Record<string, RigPose>;
  expressions?: Record<string, RigExpression>;
  metadata?: Record<string, unknown>;
}

export type RigManifestParseResult =
  | { ok: true; manifest: RigManifestV1 }
  | { ok: false; error: string };

export interface AttachedRig {
  manifestAssetId: string;
  manifest: RigManifestV1;
}

export type AttachedRigStatus =
  | { status: "ok"; rig: AttachedRig }
  | { status: "missing"; rig: null }
  | { status: "invalid"; rig: null; manifestAssetId: string; error: string };
