// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Kysely, sql, } from "kysely";
import { ActorType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import { escapeLike, } from "../../search/query";
import { type ViewsViewer, visibleCharactersTo, visibleWorldsTo, } from "./access";
import { buildGalleryNextPageUrl, loadGalleryPage, } from "./gallery";
import {
  renderGalleryCards,
  renderGalleryEmptyState,
  renderGalleryFacetsOob,
  renderGalleryLoadMore,
} from "./gallery-cards";
import { escapeHtml, htmlResponse, } from "./layout";
import { buildGallerySearchViewModel, type GallerySearchViewModel, } from "./view-models/gallery-grid";
import { defaultTranslator, loadWorldListCards, renderWorldCard, } from "./worlds-list";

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
  const data = await loadGalleryPage({ database, params, actorId, actorRole, },);
  return buildGallerySearchViewModel(data,);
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
  const append = params.get("append",) === "1";
  const body = viewModel.assets.length === 0
    ? (append ? "" : renderGalleryEmptyState("search",))
    : renderGalleryCards(viewModel, {
      action: params.get("select",) === "1" ? "pick" : "preview",
    },);

  const nextPageUrl = buildGalleryNextPageUrl("/dynamic/gallery/search", params, viewModel.page + 1,);
  return htmlResponse(
    `${body}${renderGalleryLoadMore(viewModel, nextPageUrl, { append, },)}${renderGalleryFacetsOob(viewModel.facets,)}`,
  );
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
  translate?: TranslatorFn,
): Promise<Response> {
  const tr = translate ?? defaultTranslator;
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
      <div class="title">${tr("worlds.noWorldsMatchSearch",)}</div>
      <div class="description">${tr("worlds.emptySearchHint",)}</div>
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
