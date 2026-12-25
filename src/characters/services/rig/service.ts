// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Rig manifest attach/get/detach service.
 *
 * Manifest is stored as a normal JSON asset (asset_type=other) and linked to
 * the actor via asset_links (entity_type=actor, label=rig_manifest).
 * No DB migration; additive to existing avatar flows.
 */

import type { Kysely, } from "kysely";
import { getAsset, getAssetFilePath, linkAsset, } from "../../../assets/service";
import type { AssetRecord, } from "../../../assets/service";
import { AssetLinkEntity, AssetType, } from "../../../db/enums-content";
import type { DB, } from "../../../db/schema";
import { safeJsonParse, } from "../../../utils";
import type { AttachedRig, AttachedRigStatus, RigManifestV1, } from "./types";
import { parseRigManifest, } from "./validate";

export const RIG_MANIFEST_LABEL = "rig_manifest";

export interface RigServiceError {
  code: "not_found" | "forbidden" | "invalid_manifest" | "unsupported_asset" | "io_error";
  message: string;
}

export type RigServiceResult<T,> =
  | { ok: true; value: T }
  | { ok: false; error: RigServiceError };

function isEncryptedAssetLike(asset: Pick<AssetRecord, "encryption_tier" | "encrypted_key_id">,): boolean {
  return asset.encryption_tier !== "public" && Boolean(asset.encrypted_key_id,);
}

async function readManifestJson(asset: AssetRecord, uploadDir: string,): Promise<RigServiceResult<unknown>> {
  if (isEncryptedAssetLike(asset,)) {
    return {
      ok: false,
      error: { code: "unsupported_asset", message: "Encrypted manifest assets are not supported", },
    };
  }

  const filePath = getAssetFilePath(uploadDir, asset.storage_path,);
  const file = Bun.file(filePath,);
  if (!(await file.exists())) {
    return { ok: false, error: { code: "io_error", message: "Manifest asset file is missing", }, };
  }

  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, error: { code: "io_error", message: "Manifest asset could not be read", }, };
  }

  const parsed = safeJsonParse<unknown>(text,);
  if (!parsed.ok) {
    return { ok: false, error: { code: "invalid_manifest", message: "Manifest asset is not valid JSON", }, };
  }

  return { ok: true, value: parsed.value, };
}

async function parseManifestAssetRecord(
  asset: AssetRecord,
  uploadDir: string,
): Promise<RigServiceResult<RigManifestV1>> {
  const raw = await readManifestJson(asset, uploadDir,);
  if (!raw.ok) { return raw; }
  const parsed = parseRigManifest(raw.value,);
  if (!parsed.ok) { return { ok: false, error: { code: "invalid_manifest", message: parsed.error, }, }; }
  return { ok: true, value: parsed.manifest, };
}

async function parseManifestAssetById(
  database: Kysely<DB>,
  manifestAssetId: string,
  uploadDir: string,
): Promise<RigServiceResult<RigManifestV1>> {
  const asset = await getAsset(database, manifestAssetId,);
  if (!asset) { return { ok: false, error: { code: "not_found", message: "Manifest asset not found", }, }; }
  return parseManifestAssetRecord(asset, uploadDir,);
}

/**
 * Read the attached rig manifest status for an actor.
 *
 * Invalid/missing manifest data is reported explicitly so callers can
 * distinguish "no rig" from "rig link exists but manifest is broken".
 *
 * @param database - Database handle
 * @param actorId - Actor id
 * @param uploadDir - Asset upload directory
 * @returns Attached rig status
 */
export async function getAttachedRigStatus(
  database: Kysely<DB>,
  actorId: string,
  uploadDir: string,
): Promise<AttachedRigStatus> {
  const link = await database
    .selectFrom("asset_links",)
    .select(["asset_id",],)
    .where("entity_type", "=", AssetLinkEntity.Actor,)
    .where("entity_id", "=", actorId,)
    .where("label", "=", RIG_MANIFEST_LABEL,)
    .where("archived_at", "is", null,)
    .orderBy("sort_order", "asc",)
    .orderBy("created_at", "asc",)
    .executeTakeFirst();

  if (!link) { return { status: "missing", rig: null, }; }

  const parsed = await parseManifestAssetById(database, link.asset_id, uploadDir,);
  if (!parsed.ok) {
    return {
      status: "invalid",
      rig: null,
      manifestAssetId: link.asset_id,
      error: parsed.error.message,
    };
  }

  return { status: "ok", rig: { manifestAssetId: link.asset_id, manifest: parsed.value, }, };
}

/**
 * Read the attached rig manifest for an actor.
 *
 * Invalid/missing manifest data fails safe to null.
 *
 * @param database - Database handle
 * @param actorId - Actor id
 * @param uploadDir - Asset upload directory
 * @returns Attached rig or null
 */
export async function getAttachedRigManifest(
  database: Kysely<DB>,
  actorId: string,
  uploadDir: string,
): Promise<AttachedRig | null> {
  const status = await getAttachedRigStatus(database, actorId, uploadDir,);
  return status.status === "ok" ? status.rig : null;
}

/**
 * Attach a validated rig manifest asset to an actor.
 *
 * Caller must ensure actor access and asset ownership. Replaces any existing
 * rig_manifest link for the actor.
 *
 * @param database - Database handle
 * @param actorId - Actor id
 * @param manifestAsset - Owned manifest asset record
 * @param uploadDir - Asset upload directory
 * @returns Attached rig or validation error
 */
export async function attachRigManifest(
  database: Kysely<DB>,
  actorId: string,
  manifestAsset: AssetRecord,
  uploadDir: string,
): Promise<RigServiceResult<AttachedRig>> {
  const parsed = await parseManifestAssetRecord(manifestAsset, uploadDir,);
  if (!parsed.ok) { return parsed; }

  const seen = new Map<string, (AssetRecord & { archived_at?: string | null }) | null>();
  for (const part of parsed.value.parts) {
    let ref = seen.get(part.assetId,);
    if (ref === undefined) {
      ref = (await getAsset(database, part.assetId,)) as (AssetRecord & { archived_at?: string | null }) | null;
      seen.set(part.assetId, ref,);
    }

    if (!ref) {
      return {
        ok: false,
        error: {
          code: "invalid_manifest",
          message: `Rig part ${part.id} references missing asset ${part.assetId}`,
        },
      };
    }

    if (ref.owner_id !== manifestAsset.owner_id) {
      return {
        ok: false,
        error: {
          code: "invalid_manifest",
          message: `Rig part ${part.id} references asset owned by another user (${part.assetId})`,
        },
      };
    }

    if (ref.asset_type !== AssetType.Image) {
      return {
        ok: false,
        error: {
          code: "invalid_manifest",
          message: `Rig part ${part.id} references non-image asset (${part.assetId})`,
        },
      };
    }

    if (ref.archived_at != null) {
      return {
        ok: false,
        error: {
          code: "invalid_manifest",
          message: `Rig part ${part.id} references archived asset (${part.assetId})`,
        },
      };
    }

    if (isEncryptedAssetLike(ref,)) {
      return {
        ok: false,
        error: {
          code: "invalid_manifest",
          message: `Rig part ${part.id} references encrypted asset (${part.assetId})`,
        },
      };
    }
  }

  // Replace existing manifest link for this actor.
  await database
    .deleteFrom("asset_links",)
    .where("entity_type", "=", AssetLinkEntity.Actor,)
    .where("entity_id", "=", actorId,)
    .where("label", "=", RIG_MANIFEST_LABEL,)
    .execute();

  // Remove any same-pair link so we can reinsert with the rig label.
  await database
    .deleteFrom("asset_links",)
    .where("asset_id", "=", manifestAsset.id,)
    .where("entity_type", "=", AssetLinkEntity.Actor,)
    .where("entity_id", "=", actorId,)
    .execute();

  await linkAsset({
    database,
    assetId: manifestAsset.id,
    link: {
      entityType: AssetLinkEntity.Actor,
      entityId: actorId,
      label: RIG_MANIFEST_LABEL,
    },
  },);

  return { ok: true, value: { manifestAssetId: manifestAsset.id, manifest: parsed.value, }, };
}

/**
 * Detach any rig manifest from an actor.
 *
 * @param database - Database handle
 * @param actorId - Actor id
 * @returns True when a link existed
 */
export async function detachRigManifest(database: Kysely<DB>, actorId: string,): Promise<boolean> {
  const result = await database
    .deleteFrom("asset_links",)
    .where("entity_type", "=", AssetLinkEntity.Actor,)
    .where("entity_id", "=", actorId,)
    .where("label", "=", RIG_MANIFEST_LABEL,)
    .executeTakeFirst();

  return Number(result.numDeletedRows,) > 0;
}
