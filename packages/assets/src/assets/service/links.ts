// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service — entity links
 */
import type { Kysely, } from "kysely";
import type { AssetLinkEntity, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { getChildLogger, } from "../../../../../src/logger";
import { restampAssetRagScope, } from "./rag-text";
import type { DeleteAssetLinkOpts, LinkAssetOpts, UnlinkAssetOpts, } from "./types";

/** Thrown when a link names an entity that does not exist (FK violation). */
export class LinkTargetNotFoundError extends Error {}

/** Best-effort asset_text scope re-stamp after a link change (F5 residual): the link write already committed, so a restamp failure only logs. */
async function restampAfterLinkChange(database: Kysely<DB>, assetId: string,): Promise<void> {
  try {
    const asset = await database
      .selectFrom("assets",)
      .select("owner_id",)
      .where("id", "=", assetId,)
      .executeTakeFirst();

    if (asset) { await restampAssetRagScope(database, { id: assetId, owner_id: asset.owner_id, },); }
  } catch (error: unknown) {
    getChildLogger("assets/service/links",)?.warn("asset rag scope restamp failed", {
      assetId,
      error: error instanceof Error ? error.message : String(error,),
    },);
  }
}

/**
 * Link an asset to an entity. Re-linking the same asset/entity pair is an
 * expected no-op; a missing target entity throws LinkTargetNotFoundError and
 * any other insert failure propagates to the caller.
 * @param root0
 * @param root0.database
 * @param root0.assetId
 * @param root0.link
 * @returns Promise<unknown>
 * @throws {Error}
 */
export async function linkAsset({ database, assetId, link, }: LinkAssetOpts,): Promise<void> {
  try {
    await database
      .insertInto("asset_links",)
      .values({
        asset_id: assetId,
        entity_type: link.entityType,
        entity_id: link.entityId,
        label: link.label ?? null,
      },)
      .execute();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed",)) {
      return;
    }

    if (error instanceof Error && error.message.includes("FOREIGN KEY constraint failed",)) {
      throw new LinkTargetNotFoundError(`Link target does not exist: ${link.entityType}/${link.entityId}`,);
    }

    throw error;
  }

  await restampAfterLinkChange(database, assetId,);
}

/**
 * Unlink an asset from an entity.
 * @param root0
 * @param root0.database
 * @param root0.assetId
 * @param root0.entityType
 * @param root0.entityId
 * @returns void
 */
export async function unlinkAsset({
  database,
  assetId,
  entityType,
  entityId,
}: UnlinkAssetOpts,): Promise<void> {
  await database
    .deleteFrom("asset_links",)
    .where("asset_id", "=", assetId,)
    .where("entity_type", "=", entityType,)
    .where("entity_id", "=", entityId,)
    .execute();

  await restampAfterLinkChange(database, assetId,);
}

/**
 * Delete a single link of an asset by its identifier (the linked entity's id).
 * `asset_links` PK is `(asset_id, entity_type, entity_id)`; deleting by
 * `asset_id` + `entity_id` alone over-deletes when the same `entity_id` is
 * linked under multiple `entity_type`s (e.g. an asset linked to both
 * `character:42` and `world:42`). Resolve to one exact row first and
 * refuse the operation when the match is ambiguous — the caller needs a
 * path that includes `entity_type` to disambiguate.
 * @param root0
 * @param root0.database
 * @param root0.assetId
 * @param root0.linkId
 * @returns true when exactly one link row was deleted, false when none matched
 * @throws when more than one link shares the same `(asset_id, entity_id)` pair
 */
export async function deleteAssetLink({
  database,
  assetId,
  linkId,
}: DeleteAssetLinkOpts,): Promise<boolean> {
  const matches = await database
    .selectFrom("asset_links",)
    .select(["entity_type", "entity_id",],)
    .where("asset_id", "=", assetId,)
    .where("entity_id", "=", linkId,)
    .execute();

  if (matches.length === 0) { return false; }
  if (matches.length > 1) {
    throw new Error(
      `Ambiguous link delete: asset ${assetId} has ${matches.length} links with entity_id='${linkId}' across entity_types [${
        matches.map((m,) => m.entity_type).join(", ",)
      }]. Pass entity_type to disambiguate.`,
      { cause: { matches, }, },
    );
  }

  const only = matches[0];
  if (!only) {
    return false;
  }

  const result = await database
    .deleteFrom("asset_links",)
    .where("asset_id", "=", assetId,)
    .where("entity_type", "=", only.entity_type,)
    .where("entity_id", "=", linkId,)
    .executeTakeFirst();

  const deleted = Number(result.numDeletedRows,) === 1;
  if (deleted) { await restampAfterLinkChange(database, assetId,); }

  return deleted;
}

/**
 * Get all links for an asset.
 * @param database
 * @param assetId
 * @returns void
 */
export async function getAssetLinks(
  database: Kysely<DB>,
  assetId: string,
): Promise<{ entity_type: AssetLinkEntity; entity_id: string; label: string | null }[]> {
  return database
    .selectFrom("asset_links",)
    .select(["entity_type", "entity_id", "label",],)
    .where("asset_id", "=", assetId,)
    .execute();
}
