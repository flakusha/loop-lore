// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Omni-search — shared route options + validation schemas.
 */
import { t, } from "elysia";
import type { Config, } from "../../config/schema";
import { DSL_FIELDS, } from "../../search/dsl";
import type { HandlerOpts as BaseHandlerOpts, } from "../http-utils/handler-context";

/**
 * Route options. `config` carries the NSFW section the actors arm gates on
 * (U0/N3); an absent config fails closed — NSFW-rated actors stay hidden.
 */
export interface HandlerOpts extends BaseHandlerOpts {
  config?: Config;
}

/** */

export const OmniSearchQuery = t.Object({
  /** Raw query fanned out to every surface (required). OD-21 raised the cap 200 → 500. */
  // OD-21/X-2: 500 in U1 (parser caps ≤8 field/≤16 total/≤100 per value unchanged).
  q: t.String({ minLength: 1, maxLength: 500, },),
  /** Per-surface cap. */
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 50, },),),
  chatId: t.Optional(t.String({ format: "uuid", },),),
  /** U15/P-5 sort: each surface honors its own vocab, others keep default order. */
  sort: t.Optional(t.Union([
    t.Literal("updated",),
    t.Literal("name",),
    t.Literal("rank",),
    t.Literal("newest",),
    t.Literal("score",),
  ],),),
  /** U15 per-surface show-more offsets. */
  offsetChats: t.Optional(t.Numeric({ minimum: 0, maximum: 100000, default: 0, },),),
  offsetMessages: t.Optional(t.Numeric({ minimum: 0, maximum: 100000, default: 0, },),),
  offsetAssets: t.Optional(t.Numeric({ minimum: 0, maximum: 100000, default: 0, },),),
  offsetCharacters: t.Optional(t.Numeric({ minimum: 0, maximum: 100000, default: 0, },),),
  /** Explicit representation selector; "markdown"/"md" returns a markdown hit list. */
  format: t.Optional(t.String(),),
},);

const OmniSurface = t.Union([
  t.Literal("assets",),
  t.Literal("chats",),
  t.Literal("messages",),
  t.Literal("characters",),
],);

export const OmniChatHit = t.Object({
  chatId: t.String(),
  chatName: t.String(),
  characterName: t.String(),
  characterAvatar: t.Union([t.String(), t.Null(),],),
},);

export const OmniMessageHit = t.Object({
  messageId: t.String(),
  chatId: t.String(),
  snippet: t.String(),
  /** U15 FE density; DSL-mode only. */
  chatName: t.Optional(t.String(),),
},);

export const OmniAssetHit = t.Object({
  assetId: t.String(),
  filename: t.String(),
  matchScore: t.Number(),
  /** U15 FE density; DSL-mode only. */
  width: t.Optional(t.Union([t.Number(), t.Null(),],),),
  height: t.Optional(t.Union([t.Number(), t.Null(),],),),
},);

export const OmniCharacterHit = t.Object({
  characterId: t.String(),
  name: t.String(),
  avatarAssetId: t.Union([t.String(), t.Null(),],),
},);

export const OmniSearchNotice = t.Object({
  code: t.Union([
    t.Literal("unknown-field",),
    t.Literal("unsupported-field",),
    t.Literal("bad-range",),
    t.Literal("malformed",),
    t.Literal("clause-cap",),
    t.Literal("unresolved-value",),
    t.Literal("conflicting-scope",),
  ],),
  field: t.Optional(t.String(),),
  surface: t.Optional(OmniSurface,),
},);

export const OmniSearchResponse = t.Object({
  query: t.String(),
  chats: t.Array(OmniChatHit,),
  messages: t.Array(OmniMessageHit,),
  assets: t.Array(OmniAssetHit,),
  characters: t.Array(OmniCharacterHit,),
  notices: t.Optional(t.Array(OmniSearchNotice,),),
  /** U15: filtered pre-limit totals per surface; DSL-mode only. */
  counts: t.Optional(t.Object({
    chats: t.Number(),
    messages: t.Number(),
    assets: t.Number(),
    characters: t.Number(),
  },),),
  /** U15: whether more rows exist past offset+returned; DSL-mode only. */
  hasMore: t.Optional(t.Object({
    chats: t.Boolean(),
    messages: t.Boolean(),
    assets: t.Boolean(),
    characters: t.Boolean(),
  },),),
  /** U15: surfaces that failed (hits and/or count); DSL-mode only. */
  degraded: t.Optional(t.Array(t.String(),),),
},);

const SUGGEST_FIELD_NAMES = Object.keys(DSL_FIELDS,);
const suggestFieldLiterals = SUGGEST_FIELD_NAMES.map((name,) => t.Literal(name,));

/** Query params of `GET <prefix>/search/suggest` (slice U8). */
export const OmniSuggestQuery = t.Object({
  /** Typed prefix; under 2 chars the endpoint answers an empty list (OD-12). */
  q: t.Optional(t.String({ maxLength: 100, },),),
  /** Canonical registry field — an unknown value is a 400, never a 500. */
  field: t.Union(
    suggestFieldLiterals as [
      typeof suggestFieldLiterals[number],
      ...(typeof suggestFieldLiterals)[number][],
    ],
  ),
  /** Existing four groups; must match the field's own surface or the list is empty. */
  surface: t.Optional(OmniSurface,),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 15, default: 8, },),),
},);

export const OmniSuggestItem = t.Object({
  text: t.String(),
  kind: t.Literal("value",),
  surface: OmniSurface,
  /** Full `field:value` token, quoted per the DSL grammar — the client never escapes. */
  insertText: t.String(),
},);

export const OmniSuggestResponse = t.Object({
  suggestions: t.Array(OmniSuggestItem,),
},);
