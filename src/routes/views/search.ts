// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { type Kysely, sql, } from "kysely";
import { ActorType, AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { escapeLike, } from "../../search/query";
import { can, } from "../../users/permissions";
import { type ViewsViewer, visibleCharactersTo, visibleWorldsTo, } from "./access";
import { applyGalleryAssetFilters, galleryMediaContext, GRID_PAGE_SIZE, inheritedHiddenAssetIds, } from "./gallery";
import { renderGalleryCards, renderGalleryEmptyState, } from "./gallery-cards";
import { escapeHtml, htmlResponse, } from "./layout";
import { buildGallerySearchViewModel, type GallerySearchViewModel, } from "./view-models/gallery-grid";
import { loadWorldListCards, renderWorldCard, } from "./worlds-list";

/**
 * Fetch and project the gallery search result set — the single data path
 * behind the htmx search fragment and the JSON view-model branch.
 * @param options
 * @returns the search view-model both representations share
 */
export async function loadGallerySearchViewModel(
  { database, params, actorId, actorRole, }: {
    database: Kysely<DB>;
    params: URLSearchParams;
    actorId?: string | null;
    actorRole?: string | null;
  },
): Promise<GallerySearchViewModel> {
  const query = params.get("q",)?.toLowerCase().trim() ?? "";
  const type = params.get("type",) ?? "all";
  const sort = params.get("sort",) ?? "name";
  const entityType = params.get("entityType",) ?? null;
  const entityId = params.get("entityId",) ?? null;
  const tag = params.get("tag",) ?? null;
  const page = Math.max(Math.floor(Number(params.get("page",) ?? "1",) || 1,), 1,);
  const isAdmin = can(actorRole ?? null, "admin.character",);

  let qb = database
    .selectFrom("assets",)
    .selectAll("assets",);

  // Same visibility + linked-entity + tag filters as the authenticated
  // gallery grid, so the two views cannot drift apart.
  qb = applyGalleryAssetFilters(qb, { actorId, isAdmin, entityType, entityId, tag, },);

  if (query) {
    qb = qb.where(sql<boolean>`filename like ${`%${escapeLike(query,)}%`} escape '\\'`,);
  }

  if (type !== "all" && Object.values(AssetType,).includes(type as AssetType,)) {
    qb = qb.where("asset_type", "=", type as AssetType,);
  }

  if (sort === "newest") { qb = qb.orderBy("created_at", "desc",); }
  else if (sort === "oldest") { qb = qb.orderBy("created_at", "asc",); }
  else { qb = qb.orderBy("filename", "asc",); }

  const assets = await qb.limit(GRID_PAGE_SIZE,).offset((page - 1) * GRID_PAGE_SIZE,).execute();

  // G6 visibility inheritance — hide private-owner's character assets from non-owners
  const ids = Array.from(assets, (a,) => a.id,);
  const hidden = await inheritedHiddenAssetIds(database, ids, actorId ?? null, actorRole ?? null,);

  const visible: (typeof assets)[number][] = [];
  for (const asset of assets) {
    if (!hidden.has(asset.id,)) {
      visible.push(asset,);
    }
  }

  const { tagMap, nsfwIds, } = await galleryMediaContext(database, visible, actorId ?? null,);
  return buildGallerySearchViewModel({ rows: visible, tagMap, nsfwIds, page, pageSize: GRID_PAGE_SIZE, },);
}

/**
 * @param database
 * @param params
 * @param actorId
 * @param actorRole
 * @returns the matching gallery asset cards as HTML
 */
async function serveGallerySearch(
  database: Kysely<DB>,
  params: URLSearchParams,
  actorId?: string | null,
  actorRole?: string | null,
): Promise<Response> {
  const viewModel = await loadGallerySearchViewModel({ database, params, actorId, actorRole, },);
  if (viewModel.assets.length === 0) {
    return htmlResponse(renderGalleryEmptyState("search",),);
  }

  const action = params.get("select",) === "1" ? "pick" : "preview";
  return htmlResponse(renderGalleryCards(viewModel, { action, },),);
}

/**
 * @param database
 * @param params
 * @param viewer - who is asking; scopes the rows to the characters they own
 * @returns the matching character cards as HTML
 */
async function serveCharactersSearch(
  database: Kysely<DB>,
  params: URLSearchParams,
  viewer: ViewsViewer,
): Promise<Response> {
  const query = params.get("q",)?.toLowerCase().trim() ?? "";
  const sort = params.get("sort",) ?? "name";

  let qb = database
    .selectFrom("actors",)
    .selectAll()
    .where("actor_type", "!=", ActorType.User,)
    .where(visibleCharactersTo(viewer,),);

  if (query) {
    qb = qb.where(sql<boolean>`display_name like ${`%${escapeLike(query,)}%`} escape '\\'`,);
  }

  if (sort === "newest") { qb = qb.orderBy("created_at", "desc",); }
  else if (sort === "oldest") { qb = qb.orderBy("created_at", "asc",); }
  else { qb = qb.orderBy("display_name", "asc",); }

  const actors = await qb.limit(200,).execute();

  if (actors.length === 0) {
    return htmlResponse(`<div class="empty-state" style="padding: var(--space-12)" data-testid="characters-empty">
      <div class="icon">👤</div>
      <div class="title">No characters match your search</div>
      <div class="description">Try different search terms.</div>
    </div>`,);
  }

  const cards = Array.from(actors, (c,) => {
    const avatar = c.avatar_asset_id
      ? `<img src="/api/v1/assets/${c.avatar_asset_id}/thumb" alt="Avatar" />`
      : "<span>👤</span>";

    const name = escapeHtml(c.display_name,);
    const desc = escapeHtml(c.description || "",);
    return `<div class="character-card" x-on:click="window.selectCharacterCard('${c.id}')" data-testid="character-card-${c.id}">
      <div class="card-img">${avatar}</div>
      <div class="card-body">
        <div class="name">${name}</div>
        <div class="description">${desc}</div>
      </div>
    </div>`;
  },).join("",);

  return htmlResponse(cards,);
}

/**
 * @param database
 * @param params
 * @param userId
 * @param userRole
 * @param translate request translator for localized card labels
 * @returns the worlds visible to this user matching the query, as HTML
 */
async function serveWorldsSearch(
  database: Kysely<DB>,
  params: URLSearchParams,
  userId: string | null,
  userRole: string | null,
  translate?: (key: string,) => string,
): Promise<Response> {
  const query = params.get("q",)?.toLowerCase().trim() ?? "";
  const sort = params.get("sort",) ?? "name";

  let qb = database.selectFrom("worlds",).selectAll();
  // Same arms as the worlds list: anonymous matches nothing, guest sees
  // public worlds only.
  qb = qb.where(visibleWorldsTo({ userId, userRole, },),);

  if (query) {
    const pattern = `%${escapeLike(query,)}%`;
    qb = qb.where((eb,) =>
      eb.or([
        sql`name LIKE ${pattern} ESCAPE '\\'`.$castTo<boolean>(),
        sql`description LIKE ${pattern} ESCAPE '\\'`.$castTo<boolean>(),
      ],)
    );
  }

  if (sort === "newest") { qb = qb.orderBy("created_at", "desc",); }
  else if (sort === "oldest") { qb = qb.orderBy("created_at", "asc",); }
  else { qb = qb.orderBy("name", "asc",); }

  const worlds = await qb.limit(100,).execute();

  if (worlds.length === 0) {
    return htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">🌍</div>
      <div class="title">No worlds match your search</div>
      <div class="description">Try different search terms.</div>
    </div>`,);
  }

  // Same card renderer as the worlds list (/dynamic/worlds/list) so a search
  // result shows the same previews: location/NPC counts, condition badges and
  // the age. The search path used to render a bare card with a hardcoded
  // "0 chats" tag that was never a real count.
  const items = (await loadWorldListCards(database, worlds,))
    .map((card,) => renderWorldCard(card, Date.now(), translate,))
    .join("",);

  return htmlResponse(items,);
}

export { serveCharactersSearch, serveGallerySearch, serveWorldsSearch, };
