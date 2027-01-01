// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure validator/normalizer for rig-manifest/v1.
 */

import {
  RIG_MANIFEST_VERSION,
  type RigBaseSize,
  type RigExpression,
  type RigExpressionLayerOverride,
  type RigManifestParseResult,
  type RigManifestV1,
  type RigPart,
  type RigPose,
} from "./types";

export const MAX_RIG_BASE_DIMENSION = 4096;
export const MAX_RIG_PARTS = 256;
export const MAX_RIG_POSES = 256;
export const MAX_RIG_EXPRESSIONS = 256;

function asObject(value: unknown,): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return null; }
  return value as Record<string, unknown>;
}

function isFiniteNumber(value: unknown,): value is number {
  return typeof value === "number" && Number.isFinite(value,);
}

function isNonEmptyString(value: unknown,): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseBaseSize(value: unknown,): RigBaseSize | null {
  const v = asObject(value,);
  if (!v) { return null; }
  if (!isFiniteNumber(v.w,) || !isFiniteNumber(v.h,)) { return null; }
  if (v.w <= 0 || v.h <= 0) { return null; }
  if (v.w > MAX_RIG_BASE_DIMENSION || v.h > MAX_RIG_BASE_DIMENSION) { return null; }
  return { w: v.w, h: v.h, };
}

function parsePart(value: unknown, index: number,): { ok: true; part: RigPart } | { ok: false; error: string } {
  const v = asObject(value,);
  if (!v) { return { ok: false, error: `parts[${index}] must be an object`, }; }
  if (!isNonEmptyString(v.id,)) { return { ok: false, error: `parts[${index}].id is required`, }; }
  if (!isNonEmptyString(v.assetId,)) { return { ok: false, error: `parts[${index}].assetId is required`, }; }
  for (const key of ["z", "x", "y", "anchorX", "anchorY",] as const) {
    if (!isFiniteNumber(v[key],)) { return { ok: false, error: `parts[${index}].${key} must be a finite number`, }; }
  }

  if (v.enabled !== undefined && typeof v.enabled !== "boolean") {
    return { ok: false, error: `parts[${index}].enabled must be a boolean`, };
  }

  const part: RigPart = {
    id: v.id.trim(),
    assetId: v.assetId.trim(),
    z: v.z as number,
    x: v.x as number,
    y: v.y as number,
    anchorX: v.anchorX as number,
    anchorY: v.anchorY as number,
  };

  if (typeof v.enabled === "boolean") { part.enabled = v.enabled; }
  return { ok: true, part, };
}

function parsePose(
  value: unknown,
  name: string,
  knownPartIds: ReadonlySet<string>,
): { ok: true; pose: RigPose } | { ok: false; error: string } {
  const v = asObject(value,);
  if (!v) { return { ok: false, error: `poses.${name} must be an object`, }; }
  const pose: RigPose = {};
  if (v.enabled !== undefined) {
    const enabled = asObject(v.enabled,);
    if (!enabled || Object.values(enabled,).some((entry,) => typeof entry !== "boolean")) {
      return { ok: false, error: `poses.${name}.enabled must be a boolean map`, };
    }

    for (const partId of Object.keys(enabled,)) {
      if (!knownPartIds.has(partId,)) {
        return { ok: false, error: `poses.${name}.enabled references unknown part "${partId}"`, };
      }
    }

    pose.enabled = enabled as unknown as Record<string, boolean>;
  }

  if (v.offsets !== undefined) {
    const offsetsRaw = asObject(v.offsets,);
    if (!offsetsRaw) { return { ok: false, error: `poses.${name}.offsets must be an object`, }; }
    const offsets: Record<string, { x?: number; y?: number }> = {};
    for (const [k, raw,] of Object.entries(offsetsRaw,)) {
      if (!knownPartIds.has(k,)) {
        return { ok: false, error: `poses.${name}.offsets references unknown part "${k}"`, };
      }

      const o = asObject(raw,);
      if (!o) { return { ok: false, error: `poses.${name}.offsets.${k} must be an object`, }; }
      if (o.x !== undefined && !isFiniteNumber(o.x,)) {
        return { ok: false, error: `poses.${name}.offsets.${k}.x must be a finite number`, };
      }

      if (o.y !== undefined && !isFiniteNumber(o.y,)) {
        return { ok: false, error: `poses.${name}.offsets.${k}.y must be a finite number`, };
      }

      const entry: { x?: number; y?: number } = {};
      if (isFiniteNumber(o.x,)) { entry.x = o.x; }
      if (isFiniteNumber(o.y,)) { entry.y = o.y; }
      offsets[k] = entry;
    }

    pose.offsets = offsets;
  }

  // Preserve unknown keys for forward-compat.
  for (const [k, val,] of Object.entries(v,)) {
    if (k !== "enabled" && k !== "offsets") { pose[k] = val; }
  }

  return { ok: true, pose, };
}

function parseExpressionOverride(
  value: unknown,
  expr: string,
  partId: string,
): { ok: true; override: RigExpressionLayerOverride } | { ok: false; error: string } {
  const v = asObject(value,);
  if (!v) { return { ok: false, error: `expressions.${expr}.${partId} must be an object`, }; }
  if (v.visible !== undefined && typeof v.visible !== "boolean") {
    return { ok: false, error: `expressions.${expr}.${partId}.visible must be a boolean`, };
  }

  if (v.assetId !== undefined && !isNonEmptyString(v.assetId,)) {
    return { ok: false, error: `expressions.${expr}.${partId}.assetId must be a non-empty string`, };
  }

  if (v.x !== undefined && !isFiniteNumber(v.x,)) {
    return { ok: false, error: `expressions.${expr}.${partId}.x must be a finite number`, };
  }

  if (v.y !== undefined && !isFiniteNumber(v.y,)) {
    return { ok: false, error: `expressions.${expr}.${partId}.y must be a finite number`, };
  }

  const override: RigExpressionLayerOverride = {};
  if (typeof v.visible === "boolean") { override.visible = v.visible; }
  if (typeof v.assetId === "string") { override.assetId = v.assetId.trim(); }
  if (isFiniteNumber(v.x,)) { override.x = v.x; }
  if (isFiniteNumber(v.y,)) { override.y = v.y; }
  for (const [k, val,] of Object.entries(v,)) {
    if (!(k in override)) { override[k] = val; }
  }

  return { ok: true, override, };
}

function parseExpression(
  value: unknown,
  name: string,
  knownPartIds: ReadonlySet<string>,
): { ok: true; expression: RigExpression } | { ok: false; error: string } {
  const v = asObject(value,);
  if (!v) { return { ok: false, error: `expressions.${name} must be an object`, }; }
  const expression: RigExpression = {};
  for (const [partId, raw,] of Object.entries(v,)) {
    if (!isNonEmptyString(partId,)) { return { ok: false, error: `expressions.${name} has empty part id`, }; }
    if (!knownPartIds.has(partId,)) {
      return { ok: false, error: `expressions.${name} references unknown part "${partId}"`, };
    }

    const parsed = parseExpressionOverride(raw, name, partId,);
    if (!parsed.ok) { return parsed; }
    expression[partId] = parsed.override;
  }

  return { ok: true, expression, };
}

/**
 * Validate and normalize an unknown value as a rig-manifest/v1.
 *
 * @param value - Unknown JSON value
 * @returns Typed manifest or a validation error
 */
export function parseRigManifest(value: unknown,): RigManifestParseResult {
  const root = asObject(value,);
  if (!root) { return { ok: false, error: "Manifest must be an object", }; }
  if (root.version !== RIG_MANIFEST_VERSION) {
    return { ok: false, error: `version must be "${RIG_MANIFEST_VERSION}"`, };
  }

  const baseSize = parseBaseSize(root.baseSize,);
  if (!baseSize) {
    return {
      ok: false,
      error:
        `baseSize must be { w: positive number <= ${MAX_RIG_BASE_DIMENSION}, h: positive number <= ${MAX_RIG_BASE_DIMENSION} }`,
    };
  }

  if (!Array.isArray(root.parts,)) { return { ok: false, error: "parts must be an array", }; }
  if (root.parts.length > MAX_RIG_PARTS) {
    return { ok: false, error: `parts must not exceed ${MAX_RIG_PARTS} entries`, };
  }

  const parts: RigPart[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < root.parts.length; i++) {
    const parsed = parsePart(root.parts[i], i,);
    if (!parsed.ok) { return parsed; }
    if (seenIds.has(parsed.part.id,)) { return { ok: false, error: `parts[${i}].id duplicates "${parsed.part.id}"`, }; }
    seenIds.add(parsed.part.id,);
    parts.push(parsed.part,);
  }

  const manifest: RigManifestV1 = {
    version: RIG_MANIFEST_VERSION,
    baseSize,
    parts,
  };

  if (root.name !== undefined) {
    if (!isNonEmptyString(root.name,)) { return { ok: false, error: "name must be a non-empty string", }; }
    manifest.name = root.name.trim();
  }

  if (root.poses !== undefined) {
    const posesRaw = asObject(root.poses,);
    if (!posesRaw) { return { ok: false, error: "poses must be an object", }; }
    if (!("idle" in posesRaw)) { return { ok: false, error: "poses must include idle", }; }
    const poseEntries = Object.entries(posesRaw,);
    if (poseEntries.length > MAX_RIG_POSES) {
      return { ok: false, error: `poses must not exceed ${MAX_RIG_POSES} entries`, };
    }

    const poses: Record<string, RigPose> = {};
    for (const [name, raw,] of poseEntries) {
      if (!isNonEmptyString(name,)) { return { ok: false, error: "poses has empty name", }; }
      const parsed = parsePose(raw, name, seenIds,);
      if (!parsed.ok) { return parsed; }
      poses[name] = parsed.pose;
    }

    manifest.poses = poses;
  }

  if (root.expressions !== undefined) {
    const expressionsRaw = asObject(root.expressions,);
    if (!expressionsRaw) { return { ok: false, error: "expressions must be an object", }; }
    const expressionEntries = Object.entries(expressionsRaw,);
    if (expressionEntries.length > MAX_RIG_EXPRESSIONS) {
      return { ok: false, error: `expressions must not exceed ${MAX_RIG_EXPRESSIONS} entries`, };
    }

    const expressions: Record<string, RigExpression> = {};
    for (const [name, raw,] of expressionEntries) {
      if (!isNonEmptyString(name,)) { return { ok: false, error: "expressions has empty name", }; }
      const parsed = parseExpression(raw, name, seenIds,);
      if (!parsed.ok) { return parsed; }
      expressions[name] = parsed.expression;
    }

    manifest.expressions = expressions;
  }

  if (root.metadata !== undefined) {
    const metadata = asObject(root.metadata,);
    if (!metadata) { return { ok: false, error: "metadata must be an object", }; }
    manifest.metadata = metadata;
  }

  return { ok: true, manifest, };
}
