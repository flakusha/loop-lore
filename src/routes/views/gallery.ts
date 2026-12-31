// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 315

import type { Kysely, } from "kysely";
import { nsfwFlaggedAssetIds, } from "../../assets/service";
import { visibleTagNames, } from "../../assets/service/tag-facets";
import { AssetLinkEntity, AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { ASSET_FUZZY_CANDIDATE_CAP, searchAssets, } from "../../search";
import { can, } from "../../users/permissions";
import {
  renderGalleryCards,
  renderGalleryErrorCard,
  renderGalleryFacetsOob,
  renderGalleryLoadMore,
} from "./gallery-cards";
import {
  applyGalleryAssetFilters,
  buildGalleryFacets,
  filterGalleryAssetType,
  type GalleryAssetDbRow,
  type GalleryAssetFilters,
  inheritedHiddenAssetIds,
  sortGalleryRows,
} from "./gallery-query";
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

    // Exclude hidden rows BEFORE limit/offset: filtering the fetched window
    // afterwards both shrinks the page and, combined with the filtered-total
    // hasMore below, can leave visible rows beyond the covered window
    // unreachable (they sit past the last fetched offset). Chunked AND-ed
    // NOT IN groups: SQLite bounds each list against its own bound-variable
    // limit (999/32766 by build), and a private character can link thousands
    // of assets.
    for (const chunk of chunkGalleryIds(hidden,)) {
      pageQb = pageQb.where("assets.id", "not in", chunk,) as typeof pageQb;
    }

    const rawPage = await pageQb.limit(GRID_PAGE_SIZE,).offset(offset,).execute();
    pageRows = rawPage;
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
/** NOT IN chunk size, safely under SQLite bound-variable limits (999/32766). */
const HIDDEN_ID_CHUNK = 500;

/**
 * Split the hidden-id set into AND-ed NOT IN chunks small enough for any
 * SQLite bound-variable limit.
 * @param hidden ids the viewer must not see
 * @returns {string[][]} chunks of at most {@link HIDDEN_ID_CHUNK} ids
 */
function chunkGalleryIds(hidden: ReadonlySet<string>,): string[][] {
  const all = [...hidden,];
  const chunks: string[][] = [];
  for (let i = 0; i < all.length; i += HIDDEN_ID_CHUNK) {
    chunks.push(all.slice(i, i + HIDDEN_ID_CHUNK,),);
  }

  return chunks;
}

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
