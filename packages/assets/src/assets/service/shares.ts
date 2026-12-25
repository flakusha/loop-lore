// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service — visibility + sharing
 */
import type { Kysely, } from "kysely";
import { AssetVisibility, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { getChildLogger, } from "../../../../../src/logger";
import type { EmbedFn, } from "../../../../../src/rag/ingest/types";
import { uid, } from "../../../../../src/utils";
import { syncAssetRagText, } from "./rag-text";
import type { AssetRecord, ShareAssetOpts, ShareRecord, UnshareAssetOpts, UpdateVisibilityOpts, } from "./types";

/**
 * Update an asset's visibility.
 * Only the owner can change visibility.
 * @param root0
 * @param root0.database
 * @param root0.assetId
 * @param root0.visibility
 * @param root0.actorId
 * @returns void
 */
export async function updateAssetVisibility({
  database,
  assetId,
  visibility,
  actorId,
}: UpdateVisibilityOpts,): Promise<AssetRecord | null> {
  const asset = await database.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirst();
  if (!asset) { return null; }
  if (asset.owner_id !== actorId) { return null; }

  await database.updateTable("assets",).set({ visibility, },).where("id", "=", assetId,).execute();
  return await database.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirst() as
    | AssetRecord
    | null;
}

export async function updateAssetMetadata({
  database,
  assetId,
  actorId,
  alt_text,
  license,
  attribution,
  ragEmbed,
}: {
  database: Kysely<DB>;
  assetId: string;
  actorId: string;
  alt_text?: string | null;
  license?: string | null;
  attribution?: string | null;
  ragEmbed?: EmbedFn;
},): Promise<AssetRecord | null> {
  const asset = await database.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirst();
  if (!asset) { return null; }
  if (asset.owner_id !== actorId) { return null; }
  const patch: Record<string, unknown> = {};
  if (alt_text !== undefined) { patch.alt_text = alt_text; }
  if (license !== undefined) { patch.license = license === "" ? null : license; }
  if (attribution !== undefined) { patch.attribution = attribution; }
  if (Object.keys(patch,).length === 0) { return asset as AssetRecord; }
  await database.updateTable("assets",).set(patch,).where("id", "=", assetId,).execute();
  const updated = await database.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirst();

  // Keep the asset_text RAG document in step with alt_text edits.
  // Best-effort: the metadata write already committed.
  if (alt_text !== undefined && updated) {
    try {
      await syncAssetRagText(database, updated as AssetRecord, ragEmbed,);
    } catch (error: unknown) {
      getChildLogger("assets/service/shares",)?.warn("asset rag sync failed", {
        assetId,
        error: error instanceof Error ? error.message : String(error,),
      },);
    }
  }

  return (updated as AssetRecord | undefined) ?? null;
}

/**
 * Share an asset with an actor.
 * @param root0
 * @param root0.database
 * @param root0.assetId
 * @param root0.sharedWithId
 * @param root0.sharedById
 * @returns void
 */
export class ShareTargetNotFoundError extends Error {
  constructor() {
    super("Share target not found",);
    this.name = "ShareTargetNotFoundError";
  }
}

export async function shareAsset({
  database,
  assetId,
  sharedWithId,
  sharedById,
}: ShareAssetOpts,): Promise<ShareRecord | null> {
  const asset = await database.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirst();
  if (!asset) { return null; }
  if (asset.owner_id !== sharedById) { return null; }

  const existing = await database
    .selectFrom("asset_shares",)
    .selectAll()
    .where("asset_id", "=", assetId,)
    .where("shared_with_id", "=", sharedWithId,)
    .executeTakeFirst();

  if (existing) { return existing; }

  const id = uid();
  try {
    await database
      .insertInto("asset_shares",)
      .values({ id, asset_id: assetId, shared_with_id: sharedWithId, shared_by_id: sharedById, },)
      .execute();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error,);
    if (/FOREIGN KEY constraint failed/i.test(msg,)) {
      throw new ShareTargetNotFoundError();
    }

    if (/UNIQUE constraint failed|constraint failed.*unique/i.test(msg,)) {
      const row = await database
        .selectFrom("asset_shares",)
        .selectAll()
        .where("asset_id", "=", assetId,)
        .where("shared_with_id", "=", sharedWithId,)
        .executeTakeFirst();

      if (row) { return row; }
    }

    getChildLogger("assets:shares",)?.warn(
      "share insert failed",
      { error: error instanceof Error ? error.stack ?? error.message : String(error,), },
    );

    return null; /* unknown insert failure */
  }

  // Auto-escalate visibility to shared only after the share row exists: the
  // row (not the visibility label) is what grants access, so a failed insert
  // must not leave the asset marked shared with nothing shared.
  if (asset.visibility === AssetVisibility.Private) {
    try {
      await database
        .updateTable("assets",)
        .set({ visibility: AssetVisibility.Shared, },)
        .where("id", "=", assetId,)
        .execute();
    } catch (error) {
      // The share row already grants access; a failed cosmetic label update
      // must not lose it.
      getChildLogger("assets:shares",)?.warn(
        "visibility escalation failed after share insert",
        { error: error instanceof Error ? error.stack ?? error.message : String(error,), },
      );
    }
  }

  return {
    id,
    asset_id: assetId,
    shared_with_id: sharedWithId,
    shared_by_id: sharedById,
    created_at: new Date().toISOString(),
  };
}

/**
 * Unshare an asset from an actor.
 * @param root0
 * @param root0.database
 * @param root0.assetId
 * @param root0.sharedWithId
 * @returns void
 */
export async function unshareAsset({ database, assetId, sharedWithId, }: UnshareAssetOpts,): Promise<void> {
  await database
    .deleteFrom("asset_shares",)
    .where("asset_id", "=", assetId,)
    .where("shared_with_id", "=", sharedWithId,)
    .execute();
}

/**
 * Get all shares for an asset.
 * @param database
 * @param assetId
 * @returns void
 */
export async function getAssetShares(database: Kysely<DB>, assetId: string,): Promise<ShareRecord[]> {
  return database.selectFrom("asset_shares",).selectAll().where("asset_id", "=", assetId,).execute();
}
