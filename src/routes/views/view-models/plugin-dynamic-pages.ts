// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Loaders for the `/dynamic/*` partials in `plugin-dynamic.ts` that had no
 * JSON branch: the characters search and the worlds search. Like the chats
 * and gallery loaders, they run the same query the htmx serve path runs and
 * project the rows into a plain JSON-able view-model, so a JSON `Accept` gets
 * the data instead of the HTML cards while the markup path stays untouched.
 *
 * Scoping lives in the query itself (`visibleCharactersTo`/`visibleWorldsTo`)
 * and is identical to the serve path: anonymous callers match nothing, the
 * guest tier sees public worlds only, and character rows are scoped to the
 * viewer's ownership rule — a JSON caller cannot see more than htmx does.
 */

import { type Kysely, sql, } from "kysely";
import { ActorType, } from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import { escapeLike, } from "../../../search/query";
import { type ViewsViewer, visibleCharactersTo, visibleWorldsTo, } from "../access";
import { type WorldListRow, } from "../worlds-list";

/** One character-search row: the fields the htmx card renders. */
export interface CharacterSearchItem {
  id: string;
  /** Raw display name; escaping is the renderer's job. */
  name: string;
  description: string;
  /** Thumbnail URL for the card image, or `null` when the actor has no avatar. */
  avatarUrl: string | null;
}

/**
 * @param database - database handle
 * @param params - the request's query string (`q`, `sort`)
 * @param viewer - who is asking; scopes the rows to the characters they own
 * @returns the matching characters as JSON-able rows (same query as the htmx card path)
 */
export async function loadCharactersSearchViewModel(
  { database, params, viewer, }: {
    database: Kysely<DB>;
    params: URLSearchParams;
    viewer: ViewsViewer;
  },
): Promise<CharacterSearchItem[]> {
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
  return Array.from(actors, (c,) => ({
    id: c.id,
    name: c.display_name,
    description: c.description || "",
    avatarUrl: c.avatar_asset_id ? `/api/v1/assets/${c.avatar_asset_id}/thumb` : null,
  }),);
}

/**
 * @param database - database handle
 * @param params - the request's query string (`q`, `sort`)
 * @param actorId - caller id (null when anonymous)
 * @param actorRole - caller role (null when anonymous)
 * @returns the matching worlds in the same projection as `/dynamic/worlds/list`
 */
export async function loadWorldsSearchViewModel(
  { database, params, actorId, actorRole, }: {
    database: Kysely<DB>;
    params: URLSearchParams;
    actorId: string | null;
    actorRole: string | null;
  },
): Promise<WorldListRow[]> {
  const query = params.get("q",)?.toLowerCase().trim() ?? "";
  const sort = params.get("sort",) ?? "name";

  let qb = database.selectFrom("worlds",).selectAll();
  // Same arms as the worlds list: anonymous matches nothing, guest sees
  // public worlds only.
  qb = qb.where(visibleWorldsTo({ userId: actorId, userRole: actorRole, },),);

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
  return worlds.map((w,) => ({
    id: w.id,
    name: w.name,
    description: w.description,
    updated_at: w.updated_at,
  }));
}
