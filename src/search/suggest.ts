// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Omni-search suggestion engine (slice U8, plan B §3a/§5).
 *
 * Live-DB distinct values only, pushed into SQL with an escaped `LIKE` +
 * `LIMIT` (never fetch-all), then re-ranked in memory with the shared
 * `fuzzyScore`. Every source applies the visibility predicate its surface
 * already uses in omni-search — chats: participant join; actors: owned-or-null;
 * assets: `visibleGalleryAssetFilter` (+ the assets admin bypass); tags:
 * global-or-own. Message bodies are never a source. Local DB only — nothing
 * here federates.
 *
 * NO LOGGING (OD-11): a failing source yields an empty list, never a 500 and
 * never a log line. Terms at rest are a privacy leak.
 */
import { type Kysely, sql, } from "kysely";
import { visibleGalleryAssetFilter, } from "../assets/service/read";
import type { DB, } from "../db";
import { createRateLimiter, } from "../middleware/rate-limit";
import { DSL_MAX_VALUE_LENGTH, type DslSurface, } from "./dsl";
import { escapeLike, } from "./query";
import { fuzzyScore, } from "./rank";

/** OD-12: no DB work below this prefix length (1-char LIKE is a name dump). */
export const SUGGEST_MIN_CHARS = 2;

/** SQL prefilter cap (plan B §5). */
export const SUGGEST_CANDIDATE_CAP = 50;

/**
 * Per-user suggest budget. Scoped to this module on purpose: `/search` must
 * never be rate-limited (plan A §0 invariant).
 */
export const suggestRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120, },);

/** One popover row. `insertText` is server-built; the client never escapes. */
export interface Suggestion {
  text: string;
  kind: "value";
  surface: DslSurface;
  insertText: string;
}

type SourceRun = (
  database: Kysely<DB>,
  userId: string,
  isAdmin: boolean,
  pattern: string,
) => Promise<string[]>;

interface SuggestSource {
  /** Registry surface of the field; a `surface` param must match it. */
  surface: DslSurface;
  run: SourceRun;
}

/** Chat names of the caller's own chats — the omni-search chats branch verbatim. */
async function chatNames(
  database: Kysely<DB>,
  userId: string,
  _isAdmin: boolean,
  pattern: string,
): Promise<string[]> {
  const rows = await database
    .selectFrom("chats",)
    .innerJoin("chat_participants", "chat_participants.chat_id", "chats.id",)
    .select("chats.name as value",)
    .distinct()
    .where("chat_participants.actor_id", "=", userId,)
    .where("chats.is_pinned", "!=", "archived",)
    .where(sql<boolean>`chats.name LIKE ${pattern} ESCAPE '\\'`,)
    .limit(SUGGEST_CANDIDATE_CAP,)
    .execute();

  return rows.map((row,) => row.value);
}

/** Actor display names — the omni-search actors branch verbatim (no admin arm). */
async function actorNames(
  database: Kysely<DB>,
  userId: string,
  _isAdmin: boolean,
  pattern: string,
): Promise<string[]> {
  const rows = await database
    .selectFrom("actors",)
    .select("display_name as value",)
    .distinct()
    .where((eb,) => eb("owner_id", "=", userId,).or("owner_id", "is", null,))
    .where(sql<boolean>`display_name LIKE ${pattern} ESCAPE '\\'`,)
    .limit(SUGGEST_CANDIDATE_CAP,)
    .execute();

  return rows.map((row,) => row.value);
}

/** Asset filenames — the assets provider filter (gallery inheritance included). */
async function assetFilenames(
  database: Kysely<DB>,
  userId: string,
  isAdmin: boolean,
  pattern: string,
): Promise<string[]> {
  let query = database
    .selectFrom("assets",)
    .select("filename as value",)
    .distinct()
    .where(sql<boolean>`filename LIKE ${pattern} ESCAPE '\\'`,)
    .where("archived_at", "is", null,);

  if (!isAdmin) { query = query.where((eb,) => visibleGalleryAssetFilter(eb, userId,)); }

  const rows = await query.limit(SUGGEST_CANDIDATE_CAP,).execute();
  return rows.map((row,) => row.value);
}

/** Asset tags — global scope plus the caller's own user-scoped tags. */
async function assetTags(
  database: Kysely<DB>,
  userId: string,
  _isAdmin: boolean,
  pattern: string,
): Promise<string[]> {
  const rows = await database
    .selectFrom("asset_tags",)
    .select("tag as value",)
    .distinct()
    .where((eb,) => eb("scope", "=", "global",).or("owner_id", "=", userId,))
    .where(sql<boolean>`tag LIKE ${pattern} ESCAPE '\\'`,)
    .limit(SUGGEST_CANDIDATE_CAP,)
    .execute();

  return rows.map((row,) => row.value);
}

/** Field → source. A registry field absent here simply has no suggestions. */
export const SUGGEST_SOURCES: Readonly<Record<string, SuggestSource>> = {
  "in-chat": { surface: "messages", run: chatNames, },
  name: { surface: "characters", run: actorNames, },
  filename: { surface: "assets", run: assetFilenames, },
  tag: { surface: "assets", run: assetTags, },
};

/**
 * Build the insert-ready `field:value` token. Bare unless the value needs
 * quoting (whitespace, a quote, or empty); `\"` and `\\` escape inside quotes
 * only, exactly as the DSL tokenizer reads them back.
 * @param field - canonical registry field name
 * @param value - raw DB value
 * @returns the full DSL token
 */
export function buildInsertText(field: string, value: string,): string {
  if (value === "" || /[\s"]/.test(value,)) {
    return `${field}:"${value.replaceAll("\\", "\\\\",).replaceAll('"', '\\"',)}"`;
  }

  return `${field}:${value}`;
}

function rank(field: string, surface: DslSurface, prefix: string, values: string[],): Suggestion[] {
  return values
    .filter((value,) => value.length > 0 && value.length <= DSL_MAX_VALUE_LENGTH)
    .map((value,) => ({ value, score: fuzzyScore(prefix, value,), }))
    .filter((entry,) => entry.score > 0)
    .sort((a, b,) => b.score - a.score || a.value.localeCompare(b.value,))
    .map((entry,) => ({
      text: entry.value,
      kind: "value" as const,
      surface,
      insertText: buildInsertText(field, entry.value,),
    }));
}

/** Prefix matches first, then substring matches, capped at the prefilter size. */
async function candidates(
  run: SourceRun,
  database: Kysely<DB>,
  userId: string,
  isAdmin: boolean,
  prefix: string,
): Promise<string[]> {
  const escaped = escapeLike(prefix,);
  const anchored = await run(database, userId, isAdmin, `${escaped}%`,);
  if (anchored.length >= SUGGEST_CANDIDATE_CAP) { return anchored; }

  const rest = await run(database, userId, isAdmin, `%${escaped}%`,);
  const seen = new Set(anchored,);
  return [...anchored, ...rest.filter((value,) => !seen.has(value,)),].slice(0, SUGGEST_CANDIDATE_CAP,);
}

interface CacheEntry {
  at: number;
  items: Suggestion[];
}

const CACHE_TTL_MS = 30_000;
const CACHE_MAX_ENTRIES = 500;
const cache = new Map<string, CacheEntry>();

/** Drop every cached suggestion (tests; nothing else needs it). */
export function clearSuggestCache(): void {
  cache.clear();
}

/** One suggest request, already validated by the route schema. */
export interface SuggestRequest {
  userId: string;
  isAdmin: boolean;
  field: string;
  surface?: DslSurface;
  q: string;
  limit: number;
}

/**
 * Visibility-scoped suggestions for one field. Never throws: a failing source
 * returns an empty list (failsoft, no logging).
 * @param database - typed Kysely instance
 * @param request - caller + validated params
 * @returns ranked suggestions, at most `request.limit`
 */
export async function suggestValues(
  database: Kysely<DB>,
  request: SuggestRequest,
): Promise<Suggestion[]> {
  const prefix = request.q.trim();
  if (prefix.length < SUGGEST_MIN_CHARS) { return []; }

  const source = SUGGEST_SOURCES[request.field];
  if (source === undefined || (request.surface !== undefined && request.surface !== source.surface)) {
    return [];
  }

  // The key MUST carry the caller: a prefix-only key would serve user A's
  // visible names to user B (plan B §5, leak test 9.5).
  const key = `${request.userId}\u0000${
    request.isAdmin ? 1 : 0
  }\u0000${source.surface}\u0000${request.field}\u0000${prefix.toLowerCase()}`;

  const now = Date.now();
  const cached = cache.get(key,);
  if (cached !== undefined && now - cached.at < CACHE_TTL_MS) { return cached.items.slice(0, request.limit,); }

  let values: string[];
  try {
    values = await candidates(source.run, database, request.userId, request.isAdmin, prefix,);
  } catch {
    return [];
  }

  const items = rank(request.field, source.surface, prefix, values,);
  // ponytail: 30 s TTL instead of invalidation hooks on every rename path —
  // a renamed value can linger in a popover for up to 30 s.
  cache.set(key, { at: now, items, },);
  if (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) { cache.delete(oldest,); }
  }

  return items.slice(0, request.limit,);
}
