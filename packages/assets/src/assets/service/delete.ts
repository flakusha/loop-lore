// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service — delete
 *
 * Deleting an asset also garbage-collects its matting derivatives (assets
 * linked to it with `entity_type: "asset"`). Deleting a matted derivative
 * reverts the source asset's `alpha_status` to `raw` so matting can re-run.
 */

import type { Kysely, } from "kysely";
import { AssetAlphaStatus, AssetLinkEntity, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { MATTING_SOURCE_LABEL, } from "../../../../../src/generation/matting/service";
import { getChildLogger, } from "../../../../../src/logger";
import { discardAssetBackups, } from "../../../../../src/resource/asset-backup-cleanup";
import { deleteFile, } from "./file-system";
import { removeAssetRagText, } from "./rag-text";
import { deleteAssetTags, } from "./tags";
import type { DeleteAssetOpts, } from "./types";

/**
 * Whether the asset carries at least one un-archived `asset_links` row —
 * a LIVE reference of any entity type. Shared by the delete cascade (which
 * must not GC a live-linked derivative) and the eviction sweep veto.
 * @param database
 * @param assetId
 * @returns {Promise<boolean>}
 */
export async function hasLiveLink(database: Kysely<DB>, assetId: string,): Promise<boolean> {
  const row = await database
    .selectFrom("asset_links",)
    .select("asset_id",)
    .where("asset_id", "=", assetId,)
    .where("archived_at", "is", null,)
    .executeTakeFirst();

  return row !== undefined;
}

/**
 * Lazily resolve the module logger (null before logger init).
 * @returns the cached child logger, or null outside test/logger contexts
 */
function getLog() {
  return getChildLogger("assets/service/delete",);
}

/**
 * Delete an asset record and its file.
 * @param root0
 * @param root0.database
 * @param root0.assetId
 * @param root0.uploadDir
 * @returns Promise<unknown>
 */
export async function deleteAsset({ database, assetId, uploadDir, }: DeleteAssetOpts,): Promise<boolean> {
  const asset = await database.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirst();
  if (!asset) { return false; }

  // If this is a matted derivative, revert the source asset to `raw`.
  if (asset.alpha_status === AssetAlphaStatus.Matted) {
    const sourceLink = await database
      .selectFrom("asset_links",)
      .select("entity_id",)
      .where("asset_id", "=", assetId,)
      .where("entity_type", "=", AssetLinkEntity.Asset,)
      .where("label", "=", MATTING_SOURCE_LABEL,)
      .executeTakeFirst();

    if (sourceLink) {
      await database
        .updateTable("assets",)
        .set({ alpha_status: AssetAlphaStatus.Raw, },)
        .where("id", "=", sourceLink.entity_id,)
        .execute();
    }
  }

  // GC matting derivatives of this asset (assets linking to it as source).
  const derivatives = await database
    .selectFrom("asset_links",)
    .select("asset_id",)
    .where("entity_type", "=", AssetLinkEntity.Asset,)
    .where("entity_id", "=", assetId,)
    .execute();

  // NOTE: the file unlink deliberately happens AFTER the transaction below.
  // Unlinking first meant a failed commit left a live row pointing at a file
  // that no longer existed, with no way to recover the bytes.

  // Remove child rows that reference assets.id via FK, inside one transaction
  // so a failure cannot leave partial state. Order matters:
  // - asset_links first (no inbound FKs)
  // - asset_transforms (created by createAsset -> seedBaseTransform on upload)
  // - asset_shares
  // - avatar back-references (actors/characters/personas.avatar_asset_id) are
  //   nullable NO ACTION FKs — clear them so the asset row can go
  // - deleteAssetTags removes asset_tags + asset_tag_dismissals
  // Tables with a DB-level action (character_avatars CASCADE,
  // chat_backgrounds SET NULL) are handled by SQLite.
  await database.transaction().execute(async (trx,) => {
    await trx.deleteFrom("asset_links",).where("asset_id", "=", assetId,).execute();
    // Drop inbound derivative pointers to the deleted asset first: the cascade
    // below must not treat the just-deleted parent as a live link that keeps
    // every derivative alive. Other live links still veto the GC.
    await trx.deleteFrom("asset_links",).where("entity_id", "=", assetId,).where(
      "entity_type",
      "=",
      AssetLinkEntity.Asset,
    ).execute();

    await trx.deleteFrom("asset_transforms",).where("asset_id", "=", assetId,).execute();
    await trx.deleteFrom("asset_shares",).where("asset_id", "=", assetId,).execute();
    for (const table of ["actors", "characters", "personas",] as const) {
      await trx.updateTable(table,).set({ avatar_asset_id: null, },).where("avatar_asset_id", "=", assetId,).execute();
    }

    await deleteAssetTags(trx, assetId,);
    await trx.deleteFrom("assets",).where("id", "=", assetId,).execute();
  },);

  // Best-effort: drop the asset_text RAG document with the row. A failure
  // here leaves a stale searchable doc, never a failed delete.
  try {
    await removeAssetRagText(database, assetId,);
  } catch (error: unknown) {
    getLog()?.warn("asset rag cleanup failed", {
      assetId,
      ownerId: asset.owner_id,
      error: error instanceof Error ? error.message : String(error,),
    },);
  }

  // Best-effort: cancel scheduled asset backups and drop the rows already
  // stored. Asset-upload backups live in backup_records (resource_type='asset')
  // with the asset id in the payload JSON. Cancelling first stops a new
  // schedule, draining the write chain catches one already in flight, and the
  // payload parse removes whatever landed. A cleanup failure must not fail
  // the delete.
  try {
    await discardAssetBackups(database, asset.owner_id, assetId,);
  } catch (error: unknown) {
    getLog()?.warn("asset backup cleanup failed", {
      assetId,
      ownerId: asset.owner_id,
      error: error instanceof Error ? error.message : String(error,),
    },);
  }

  // The record is committed gone; only now is it safe to unlink. A missing file
  // degrades the read path to null (service/read.ts), so a row-then-file window
  // is the safer failure mode than a file-then-row one.
  try {
    deleteFile(uploadDir, asset.storage_path,);
  } catch (error: unknown) {
    getLog()?.warn("asset file unlink failed after row deletion", {
      assetId,
      storagePath: asset.storage_path,
      error: error instanceof Error ? error.message : String(error,),
    },);
  }

  // The thumbnail is a second file of the same asset; leaving it behind
  // orphans a derivative on disk (and, for an encrypted asset, a plaintext
  // copy of the image). Same warn-on-failure contract as the raw unlink: a
  // failed unlink must not fail the delete.
  if (asset.thumbnail_path) {
    try {
      deleteFile(uploadDir, asset.thumbnail_path,);
    } catch (error: unknown) {
      getLog()?.warn("asset thumbnail unlink failed after row deletion", {
        assetId,
        thumbnailPath: asset.thumbnail_path,
        error: error instanceof Error ? error.message : String(error,),
      },);
    }
  }

  // Delete derivatives after the raw record is gone (recursive, depth-bounded
  // by the link structure: derivatives never link to other derivatives).
  // A derivative that still carries a LIVE link of any entity type survives —
  // evicting the archived source must never orphan an in-use derivative.
  for (const derivative of derivatives) {
    if (await hasLiveLink(database, derivative.asset_id,)) { continue; }
    await deleteAsset({ database, assetId: derivative.asset_id, uploadDir, },);
  }

  return true;
}
