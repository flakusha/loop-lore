// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Remote character-source route schemas (`/character-sources*` under the
 * import plugin). Mirrors the `CharacterSource` contract in
 * `src/characters/sources/types.ts`.
 */

import { t, } from "elysia";

/** `GET /character-sources/:provider/search` query. `tags`/`excludeTags`
 * accept repeated params or one comma-separated value; the handler
 * normalises both to a string list. */
export const CharacterSourceSearchQuery = t.Object({
  q: t.Optional(t.String({ maxLength: 256, },),),
  page: t.Optional(t.Numeric({ minimum: 1, default: 1, },),),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 100, default: 20, },),),
  nsfw: t.Optional(t.Boolean(),),
  tags: t.Optional(t.Union([t.Array(t.String({ maxLength: 64, },),), t.String({ maxLength: 512, },)],),),
  excludeTags: t.Optional(t.Union([t.Array(t.String({ maxLength: 64, },),), t.String({ maxLength: 512, },)],),),
  sort: t.Optional(t.String({ maxLength: 64, },),),
},);

/** Route param naming the remote provider (`chub`, …). */
export const CharacterSourceProviderParams = t.Object({
  provider: t.String({ minLength: 1, maxLength: 64, },),
},);

/** Body of `POST /actors/import-remote`. */
export const ImportRemoteBody = t.Object({
  provider: t.String({ minLength: 1, maxLength: 64, },),
  remoteId: t.String({ minLength: 1, maxLength: 512, },),
},);

/** Body of `POST /actors/:actorId/import-lorebook`. */
export const ImportLorebookBody = t.Object({
  provider: t.String({ minLength: 1, maxLength: 64, },),
  remoteId: t.String({ minLength: 1, maxLength: 512, },),
},);

/** Body of `POST /actors/import-url`. */
export const ImportUrlBody = t.Object({
  url: t.String({ minLength: 8, maxLength: 2048, },),
},);

/** One row of `GET /character-sources`. */
export const CharacterSourceSummary = t.Object({
  id: t.String(),
  label: t.String(),
  health: t.Union([
    t.Literal("ok",),
    t.Literal("rate_limited",),
    t.Literal("blocked",),
    t.Literal("needs_key",),
  ],),
},);

/** Normalised remote character, as returned inside a search page. */
export const SourceCharacter = t.Object({
  provider: t.String(),
  remoteId: t.String(),
  name: t.String(),
  creator: t.Optional(t.String(),),
  description: t.Optional(t.String(),),
  tags: t.Array(t.String(),),
  nsfw: t.Boolean(),
  avatarUrl: t.Optional(t.String(),),
  downloads: t.Optional(t.Number(),),
  updatedAt: t.Optional(t.String(),),
},);

/** `GET /character-sources/:provider/search` 200 body. */
export const SourceSearchResponse = t.Object({
  items: t.Array(SourceCharacter,),
  total: t.Number(),
  page: t.Number(),
  pageSize: t.Number(),
},);
