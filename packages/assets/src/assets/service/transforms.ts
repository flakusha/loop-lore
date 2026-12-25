// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset transform service — per-context framing metadata (crop, zoom,
 * rotation, focal point) stored as data, never baked pixels.
 *
 * Resolution precedence: explicit `context` row → `default` row → undefined
 * (caller falls back to CSS defaults). One source image serves every render
 * context; `sprite` context feeds VN stage compositing.
 *
 * Validation failures throw the tagged {@link InvalidTransformError} so the
 * controller can classify them (400 with the validation message) without
 * leaking unexpected internal error text (DB failures, invariant violations
 * → sanitized 500). See `packages/core/src/errors/tagged.ts` for the carrier convention.
 */
import { TaggedError, } from "@loop-lore/core/errors/tagged";
import type { Kysely, } from "kysely";
import { TransformContext, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import type { AssetTransforms, } from "../../../../../src/db/schema-core";
import { upsertByUnique, } from "../../../../../src/db/upsert-helpers";

export type { AssetTransforms, };

/** A transform value failed range validation — see {@link assertValidTransform}. */
export class InvalidTransformError extends TaggedError<"assets-invalid-transform"> {
  readonly tag = "assets-invalid-transform" as const;
}

/** Normalized framing values: crop/focal in 0..1, zoom > 0, rotation degrees. */
export interface TransformValues {
  cropX?: number | null;
  cropY?: number | null;
  cropW?: number | null;
  cropH?: number | null;
  zoom?: number | null;
  rotation?: number | null;
  focalPointX?: number | null;
  focalPointY?: number | null;
}

/**
 * Heuristic seed focal point for freshly stored images: horizontal center,
 * upper third — where portrait heads land in generated/standing-figure
 * framing. Manual placement always overrides; a real face detector can
 * replace this seed later without schema changes.
 */
export const SEED_FOCAL_POINT = { x: 0.5, y: 0.35, } as const;

/**
 * @param values
 * @throws {InvalidTransformError} when a finite transform value is out of range.
 */
function assertValidTransform(values: TransformValues,): void {
  for (const [key, value,] of Object.entries(values,)) {
    if (value === undefined || value === null) { continue; }
    if (!Number.isFinite(value,)) { throw new InvalidTransformError(`${key} must be finite`,); }
    if (key === "zoom" && value <= 0) { throw new InvalidTransformError("zoom must be > 0",); }
    if (key !== "zoom" && key !== "rotation" && (value < 0 || value > 1)) {
      throw new InvalidTransformError(`${key} must be within 0..1`,);
    }
  }
}

/**
 * Idempotent upsert of one (asset, context) transform row.
 * @param db
 * @param assetId
 * @param context
 * @param values
 * @returns the persisted transform row
 * @throws {Error}
 */
export async function upsertAssetTransform(
  db: Kysely<DB>,
  assetId: string,
  context: TransformContext,
  values: TransformValues,
): Promise<AssetTransforms> {
  assertValidTransform(values,);
  await upsertByUnique(db, "asset_transforms", {
    asset_id: assetId,
    context,
    crop_x: values.cropX ?? null,
    crop_y: values.cropY ?? null,
    crop_w: values.cropW ?? null,
    crop_h: values.cropH ?? null,
    zoom: values.zoom ?? null,
    rotation: values.rotation ?? null,
    focal_point_x: values.focalPointX ?? null,
    focal_point_y: values.focalPointY ?? null,
    updated_at: new Date().toISOString(),
  }, ["asset_id", "context",],);

  const row = await getAssetTransform(db, assetId, context,);
  if (!row) { throw new Error("Transform upsert did not persist",); }
  return row;
}

/**
 * Read one (asset, context) transform row.
 * @param db
 * @param assetId
 * @param context
 * @returns the transform row, or undefined when absent
 */
export async function getAssetTransform(
  db: Kysely<DB>,
  assetId: string,
  context: TransformContext,
): Promise<AssetTransforms | undefined> {
  const row = await db.selectFrom("asset_transforms",).selectAll()
    .where("asset_id", "=", assetId,).where("context", "=", context,)
    .executeTakeFirst();

  return row as AssetTransforms | undefined;
}

/**
 * Resolve the effective transform: context row, else default row.
 * @param db
 * @param assetId
 * @param context
 * @returns the effective transform row, or undefined when none exists
 */
export async function resolveAssetTransform(
  db: Kysely<DB>,
  assetId: string,
  context: TransformContext,
): Promise<AssetTransforms | undefined> {
  return (await getAssetTransform(db, assetId, context,)) ??
    (context === TransformContext.Default
      ? undefined
      : await getAssetTransform(db, assetId, TransformContext.Default,));
}

/**
 * Seed the default-context row for a fresh image when none exists.
 * @param db
 * @param assetId
 * @returns resolves once the default row exists
 */
export async function seedBaseTransform(db: Kysely<DB>, assetId: string,): Promise<void> {
  if (await getAssetTransform(db, assetId, TransformContext.Default,)) { return; }
  await upsertAssetTransform(db, assetId, TransformContext.Default, {
    focalPointX: SEED_FOCAL_POINT.x,
    focalPointY: SEED_FOCAL_POINT.y,
  },);
}
