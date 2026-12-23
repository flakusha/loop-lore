// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 315

import type { Kysely, Selectable, SelectQueryBuilder, } from "kysely";
import { nsfwFlaggedAssetIds, } from "../../assets/service";
import { visibleGalleryAssetFilter, } from "../../assets/service/read";
import { visibleTagNames, } from "../../assets/service/tag-facets";
import { ActorType, ActorVisibility, AssetLinkEntity, AssetTagScope, AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { ASSET_FUZZY_CANDIDATE_CAP, searchAssets, } from "../../search";
import { can, } from "../../users/permissions";
import {
  renderGalleryCards,
  renderGalleryErrorCard,
  renderGalleryFacetsOob,
  renderGalleryLoadMore,
} from "./gallery-cards";
import { htmlResponse, } from "./layout";
import {
  buildGalleryGridViewModel,
  type GalleryFacets,
  type GalleryGridViewModel,
} from "./view-models/gallery-grid";
export const GRID_PAGE_SIZE = 200;

/**
 * Tag names + NSFW flags for one page of visible asset rows — the shared
 * media context behind the gallery grid and search loaders.
 * @param database Kysely handle
 * @param visible already-visible asset rows (only `id` is read)
 * @param actorId viewer id for user-scoped tag facets (null = anonymous)
 * @returns {Promise<{tagMap: ReadonlyMap<string, string[]>; nsfwIds: ReadonlySet<string>}>} tag names plus the v1 NSFW rating signal per asset
 */
export async function galleryMediaContext(
  database: Kysely<DB>,
  visible: ReadonlyArray<{ id: string }>,
  actorId: string | null,
): Promise<{ tagMap: ReadonlyMap<string, string[]>; nsfwIds: ReadonlySet<string> }> {
  const ids = Array.from(visible, (a,) => a.id,);
  const tagMap = await visibleTagNames(database, ids, actorId,);
  const nsfwIds = await nsfwFlaggedAssetIds(database, ids,);
  return { tagMap, nsfwIds, };
}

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
async function inheritedHiddenAssetIds(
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

/** Shared result of loading one gallery page for either the grid or search. */
export interface GalleryPageData {
  rows: GalleryAssetDbRow[];
  tagMap: ReadonlyMap<string, string[]>;
  nsfwIds: ReadonlySet<string>;
  page: number;
  pageSize: number;
  hasMore: boolean;
  facets: GalleryFacets;
}

type GalleryAssetDbRow = Selectable<DB["assets"]>;

function compareGalleryText(a: string, b: string,): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortGalleryRows(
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

function buildGalleryFacets(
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

function filterGalleryAssetType<QB extends SelectQueryBuilder<DB, "assets", any>,>(
  qb: QB,
  typeParam: string | null,
): QB {
  if (typeParam !== null && typeParam !== "all" && Object.values(AssetType,).includes(typeParam as AssetType,)) {
    return qb.where("asset_type", "=", typeParam as AssetType,) as QB;
  }

  return qb;
}

/**
 * Build the URL for the next gallery page, always tagging it as an append
 * request so the load-more response replaces the old control out-of-band.
 * @param endpoint - `/dynamic/gallery/grid` or `/dynamic/gallery/search`
 * @param params - current query params
 * @param page - next 1-based page number
 * @returns the next-page URL
 */
export function buildGalleryNextPageUrl(
  endpoint: string,
  params: URLSearchParams | undefined,
  page: number,
): string {
  const next = new URLSearchParams(params,);
  next.set("page", String(page,),);
  next.set("append", "1",);
  return `${endpoint}?${next.toString()}`;
}

/**
 * Fetch and project one gallery page — the single data path behind both the
 * htmx grid/search fragments and the JSON view-model branches.
 * @param options
 * @returns visible rows, media context, pager state, and facet counts
 */
export async function loadGalleryPage(
  { database, params, actorId, actorRole, }: {
    database: Kysely<DB>;
    params?: URLSearchParams;
    actorId?: string | null;
    actorRole?: string | null;
  },
): Promise<GalleryPageData> {
  const isAdmin = can(actorRole ?? null, "admin.character",);
  const entityType = params?.get("entityType",) ?? null;
  const entityId = params?.get("entityId",) ?? null;
  const tag = params?.get("tag",) ?? null;
  const typeParam = params?.get("type",) ?? null;
  const query = params?.get("q",)?.toLowerCase().trim() ?? "";
  const sortParam = params?.get("sort",) ?? null;
  const sort = sortParam === "name" || sortParam === "newest" || sortParam === "oldest" ? sortParam : null;
  const page = Math.max(Math.floor(Number(params?.get("page",) ?? "1",) || 1,), 1,);
  const offset = (page - 1) * GRID_PAGE_SIZE;
  const filters: GalleryAssetFilters = { actorId, isAdmin, entityType, entityId, tag, };

  let base = applyGalleryAssetFilters(database.selectFrom("assets",), filters,);
  base = filterGalleryAssetType(base, typeParam,);

  let pageRows: GalleryAssetDbRow[];
  let allMeta: { id: string; asset_type: AssetType }[];
  let hasMore: boolean;

  if (query) {
    const typeValue = typeParam !== null && typeParam !== "all" &&
        Object.values(AssetType,).includes(typeParam as AssetType,)
      ? typeParam as AssetType
      : undefined;

    const hits = await searchAssets(database, query, {
      userId: actorId ?? null,
      userRole: actorRole ?? null,
      isAdmin: true,
      topK: ASSET_FUZZY_CANDIDATE_CAP,
      assetType: typeValue,
    },);

    const hitIds = hits.map((h,) => h.id);
    let matched: GalleryAssetDbRow[] = [];
    if (hitIds.length > 0) {
      let qb = database
        .selectFrom("assets",)
        .selectAll("assets",)
        .where("id", "in", hitIds,);

      qb = applyGalleryAssetFilters(qb, filters,);
      qb = filterGalleryAssetType(qb, typeParam,);
      const fetched = await qb.execute();
      const byId = new Map(fetched.map((row,) => [row.id, row,] as const),);
      matched = hitIds.map((id,) => byId.get(id,)).filter((row,): row is GalleryAssetDbRow => row !== undefined);
      if (!isAdmin) {
        const hidden = await inheritedHiddenAssetIds(
          database,
          matched.map((row,) => row.id),
          actorId ?? null,
          actorRole ?? null,
        );

        if (hidden.size > 0) {
          matched = matched.filter((row,) => !hidden.has(row.id,));
        }
      }

      if (sort !== null) {
        matched = sortGalleryRows(matched, sort,);
      }
    }

    allMeta = matched.map((row,) => ({ id: row.id, asset_type: row.asset_type, }));
    pageRows = matched.slice(offset, offset + GRID_PAGE_SIZE,);
    hasMore = offset + GRID_PAGE_SIZE < matched.length;
  } else {
    const rawMeta = await base.select(["id", "asset_type",],).execute();
    let hidden = new Set<string>();
    if (!isAdmin) {
      hidden = await inheritedHiddenAssetIds(
        database,
        rawMeta.map((row,) => row.id),
        actorId ?? null,
        actorRole ?? null,
      );
    }

    allMeta = hidden.size > 0 ? rawMeta.filter((row,) => !hidden.has(row.id,)) : rawMeta;

    let pageQb = base.selectAll("assets",);
    if (sort === "newest") {
      pageQb = pageQb.orderBy("created_at", "desc",).orderBy("filename", "asc",);
    } else if (sort === "oldest") {
      pageQb = pageQb.orderBy("created_at", "asc",).orderBy("filename", "asc",);
    } else {
      pageQb = pageQb.orderBy("filename", "asc",);
    }

    const rawPage = await pageQb.limit(GRID_PAGE_SIZE,).offset(offset,).execute();
    pageRows = hidden.size > 0 ? rawPage.filter((row,) => !hidden.has(row.id,)) : rawPage;
    hasMore = offset + GRID_PAGE_SIZE < allMeta.length;
  }

  const tagMap = await visibleTagNames(database, allMeta.map((row,) => row.id), actorId ?? null,);
  const nsfwIds = await nsfwFlaggedAssetIds(database, pageRows.map((row,) => row.id),);
  const facets = buildGalleryFacets(allMeta, tagMap,);
  return { rows: pageRows, tagMap, nsfwIds, page, pageSize: GRID_PAGE_SIZE, hasMore, facets, };
}

/**
 * Outcome of loading the gallery grid: either the view-model both
 * representations share, or the validation error the htmx view renders as an
 * error card.
 */
export type GalleryGridLoad =
  | { ok: true; viewModel: GalleryGridViewModel }
  | { ok: false; error: string };

/**
 * Fetch and project one page of gallery assets — the single data path behind
 * the htmx grid fragment and the JSON view-model branch.
 * @param options
 * @returns the view-model, or `{ ok: false }` for an invalid filter combination
 */
export async function loadGalleryGridViewModel(
  { database, params, actorId, actorRole, }: {
    database: Kysely<DB>;
    params?: URLSearchParams;
    actorId?: string | null;
    actorRole?: string | null;
  },
): Promise<GalleryGridLoad> {
  const entityTypeParam = params?.get("entityType",) ?? null;
  if (
    entityTypeParam !== null &&
    !Object.values(AssetLinkEntity,).includes(entityTypeParam as AssetLinkEntity,)
  ) {
    return { ok: false, error: "Invalid entity type", };
  }

  const data = await loadGalleryPage({ database, params, actorId, actorRole, },);
  return { ok: true, viewModel: buildGalleryGridViewModel(data,), };
}

/**
 * @param database
 * @param params
 * @param actorId
 * @param actorRole
 * @returns the paginated gallery-grid HTML fragment
 */
async function serveGalleryGrid(
  database: Kysely<DB>,
  params?: URLSearchParams,
  actorId?: string | null,
  actorRole?: string | null,
): Promise<Response> {
  const load = await loadGalleryGridViewModel({ database, params, actorId, actorRole, },);
  if (!load.ok) {
    return htmlResponse(renderGalleryErrorCard(load.error,),);
  }

  const append = params?.get("append",) === "1";
  const cards = append && load.viewModel.assets.length === 0 ? "" : renderGalleryCards(load.viewModel,);
  const nextPageUrl = buildGalleryNextPageUrl("/dynamic/gallery/grid", params, load.viewModel.page + 1,);
  const loadMore = renderGalleryLoadMore(load.viewModel, nextPageUrl, { append, },);
  const facets = load.viewModel.facets ? renderGalleryFacetsOob(load.viewModel.facets,) : "";
  return htmlResponse(`${cards}${loadMore}${facets}`,);
}

export { inheritedHiddenAssetIds, serveGalleryGrid, };
