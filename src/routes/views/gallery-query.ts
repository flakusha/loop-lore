// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Gallery query layer — shared asset filters, visibility inheritance,
 * sorting, facet counts, and asset-type filtering behind the gallery
 * grid and search loaders.
 */
import type { Kysely, Selectable, SelectQueryBuilder, } from "kysely";
import { visibleGalleryAssetFilter, } from "../../assets/service/read";
import { ActorType, ActorVisibility, AssetLinkEntity, AssetTagScope, AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";
import type { GalleryFacets, } from "./view-models/gallery-grid";

/** Filter inputs shared by the gallery grid and the gallery search. */
export interface GalleryAssetFilters {
  /** Viewer actor id (empty when anonymous). */
  actorId: string | null | undefined;
  /** True when the viewer holds `admin.character` (bypasses visibility). */
  isAdmin: boolean;
  /** `entityType` query param, or null. */
  entityType: string | null;
  /** `entityId` query param, or null. */
  entityId: string | null;
  /** `tag` query param, or null. */
  tag: string | null;
}

/**
 * Apply the gallery asset filters — visibility, linked-entity, and visible-tag —
 * shared verbatim by the grid and the search so the two cannot drift apart.
 * @param qb Asset query builder.
 * @param filters
 * @returns The narrowed query builder.
 */
export function applyGalleryAssetFilters<QB extends SelectQueryBuilder<DB, "assets", any>,>(
  qb: QB,
  filters: GalleryAssetFilters,
): QB {
  const { actorId, isAdmin, entityType, entityId, tag, } = filters;
  let out = qb;

  // Same visibility model as listAssets: public, owned by the viewer, or
  // explicitly shared with the viewer — plus assets linked to a PUBLIC
  // character, whose avatars inherit the character's visibility (G6).
  if (!isAdmin) {
    out = out.where((eb,) => visibleGalleryAssetFilter(eb, actorId ?? "",)) as QB;
  }

  // Filter by linked entity when entityType/entityId provided
  if (entityType !== null && entityId && Object.values(AssetLinkEntity,).includes(entityType as AssetLinkEntity,)) {
    out = out
      .innerJoin("asset_links", "asset_links.asset_id", "assets.id",)
      .where("asset_links.entity_type", "=", entityType as AssetLinkEntity,)
      .where("asset_links.entity_id", "=", entityId,) as QB;
  }

  // Filter by visible tag name when `tag` provided: global tags plus the
  // viewer's own user-scoped tags — other users' private tags never match.
  if (tag !== null && tag !== "all") {
    out = out.where((eb,) =>
      eb.exists(
        eb.selectFrom("asset_tags as ft",)
          .select("ft.id",)
          .whereRef("ft.asset_id", "=", "assets.id",)
          .where("ft.tag", "=", tag,)
          .where((eb2,) =>
            eb2.or([
              eb2("ft.scope", "=", AssetTagScope.Global,),
              eb2("ft.owner_id", "=", actorId ?? "",),
            ],)
          ),
      )
    ) as QB;
  }

  return out;
}

/**
 * Visibility inheritance (G6): filter out assets whose only/any actor link points
 * to a character the viewer does not own, when that character is private.
 *
 * Character avatars are linked via asset_links (entity_type="actor",
 * entity_id = actor id). A private character's avatars must be visible only to
 * the character's owner (public characters keep their assets public). This is a
 * gallery-layer filter — the assets themselves are not modified.
 *
 * Returns the set of asset IDs to hide. Non-owner viewers see nothing of the
 * private character's assets; admins (admin.character) see all.
 * @returns the asset IDs this viewer must not see
 * @param database
 * @param assetIds
 * @param actorId
 * @param actorRole
 */
export async function inheritedHiddenAssetIds(
  database: Kysely<DB>,
  assetIds: readonly string[],
  actorId: string | null,
  actorRole: string | null,
): Promise<Set<string>> {
  if (assetIds.length === 0) { return new Set(); }
  if (can(actorRole, "admin.character",)) { return new Set(); }

  // actor links for the candidate assets that belong to a *private* character
  const privateLinks = await database
    .selectFrom("asset_links",)
    .innerJoin("actors", "actors.id", "asset_links.entity_id",)
    .select(["asset_links.asset_id", "actors.owner_id",],)
    .where("asset_links.entity_type", "=", AssetLinkEntity.Actor,)
    .where("actors.actor_type", "=", ActorType.Character,)
    .where("actors.visibility", "=", ActorVisibility.Private,)
    .where("asset_links.asset_id", "in", assetIds as never,)
    .execute();

  const hidden = new Set<string>();
  for (const link of privateLinks) {
    if (link.owner_id !== actorId) {
      hidden.add(link.asset_id,);
    }
  }

  return hidden;
}

export type GalleryAssetDbRow = Selectable<DB["assets"]>;

function compareGalleryText(a: string, b: string,): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortGalleryRows(
  rows: GalleryAssetDbRow[],
  sort: "name" | "newest" | "oldest",
): GalleryAssetDbRow[] {
  const copy = [...rows,];
  copy.sort((a, b,) => {
    if (sort === "name") { return compareGalleryText(a.filename, b.filename,); }
    const dir = sort === "newest" ? -1 : 1;
    if (a.created_at === b.created_at) { return compareGalleryText(a.filename, b.filename,); }
    return a.created_at < b.created_at ? -dir : dir;
  },);

  return copy;
}

export function buildGalleryFacets(
  rows: readonly { id: string; asset_type: AssetType }[],
  tagMap: ReadonlyMap<string, string[]>,
): GalleryFacets {
  const types: Record<string, number> = {};
  const tags: Record<string, number> = {};
  for (const row of rows) {
    types[row.asset_type] = (types[row.asset_type] ?? 0) + 1;
  }

  for (const names of tagMap.values()) {
    for (const tag of names) {
      tags[tag] = (tags[tag] ?? 0) + 1;
    }
  }

  return { types, tags, };
}

export function filterGalleryAssetType<QB extends SelectQueryBuilder<DB, "assets", any>,>(
  qb: QB,
  typeParam: string | null,
): QB {
  if (typeParam !== null && typeParam !== "all" && Object.values(AssetType,).includes(typeParam as AssetType,)) {
    return qb.where("asset_type", "=", typeParam as AssetType,) as QB;
  }

  return qb;
}
