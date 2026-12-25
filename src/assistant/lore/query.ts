// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only lore queries for the assistant lorebook commands.
 *
 * The smallest query surface over the EXISTING lore tables
 * (`world_lore_entries`, `actor_lore_entries`) — no migration, no schema
 * change. Access control is NOT decided here: the commands in
 * `src/assistant/commands/lore.ts` check world membership / actor ownership
 * through `requireWorldAccess` and owner-scoped WHERE clauses, so another
 * user's row is only ever fetched after (or narrowed by) an access check.
 */

import { type ExpressionBuilder, type Kysely, sql, } from "kysely";
import type { DB, } from "../../db/schema";

/** Which lore table a query targets. */
export type LoreSource = "world" | "actor";

/** Projection shared by list/search/show. */
export interface LoreEntryRow {
  id: string;
  name: string | null;
  comment: string | null;
  content: string;
  /** Present on world entries; actor entries may carry a parent world. */
  world_id: string | null;
  actor_id: string | null;
}

/** Options for {@link listLoreEntries} / {@link searchLoreEntries}. */
export interface LoreQueryOpts {
  /** World scope: entries of `world_lore_entries.world_id`. */
  worldId?: string;
  /** Actor scope: entries of `actor_lore_entries.actor_id`. */
  actorId?: string;
  /** Maximum rows returned; the service clamps to a small page. */
  limit?: number;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// `world_lore_entries` has no `actor_id` column; each table maps onto the
// shared projection with its own select list.
const WORLD_COLUMNS = ["id", "name", "comment", "content", "world_id",] as const;
const ACTOR_COLUMNS = ["id", "name", "comment", "content", "world_id", "actor_id",] as const;

type LoreWhereBuilder = ExpressionBuilder<DB, "world_lore_entries">;
type ActorLoreWhereBuilder = ExpressionBuilder<DB, "actor_lore_entries">;

function limitOf(opts: LoreQueryOpts,): number {
  const raw = opts.limit ?? DEFAULT_LIMIT;
  if (!Number.isFinite(raw,) || raw < 1) { return DEFAULT_LIMIT; }
  return Math.min(Math.floor(raw,), MAX_LIMIT,);
}

/** LIKE pattern for a literal keyword (metacharacters escaped). */
export function containsPattern(query: string,): string {
  return `%${query.replace(/[\\%_]/g, (c,) => `\\${c}`,)}%`;
}

// SQLite LIKE has no default escape character: bind one explicitly so the
// escaped pattern matches literally.
function worldOr(eb: LoreWhereBuilder, pattern: string,) {
  return eb.or([
    sql<boolean>`${eb.ref("name",)} like ${pattern} escape '\\'`,
    sql<boolean>`${eb.ref("keys",)} like ${pattern} escape '\\'`,
    sql<boolean>`${eb.ref("content",)} like ${pattern} escape '\\'`,
  ],);
}

function actorOr(eb: ActorLoreWhereBuilder, pattern: string,) {
  return eb.or([
    sql<boolean>`${eb.ref("name",)} like ${pattern} escape '\\'`,
    sql<boolean>`${eb.ref("keys",)} like ${pattern} escape '\\'`,
    sql<boolean>`${eb.ref("content",)} like ${pattern} escape '\\'`,
  ],);
}

/**
 * List lore entries in one scope (world or actor), insertion order first.
 * @param db
 * @param opts exactly one of `worldId` / `actorId` must be set
 * @returns rows in `sort_order` then `insertion_order` order
 */
export async function listLoreEntries(
  db: Kysely<DB>,
  opts: LoreQueryOpts,
): Promise<LoreEntryRow[]> {
  const limit = limitOf(opts,);
  if (opts.worldId !== undefined) {
    const rows = await db
      .selectFrom("world_lore_entries",)
      .select(WORLD_COLUMNS,)
      .where("world_id", "=", opts.worldId,)
      .orderBy("sort_order", "asc",)
      .orderBy("insertion_order", "asc",)
      .limit(limit,)
      .execute();

    return rows.map((r,) => ({ ...r, actor_id: null, }));
  }

  if (opts.actorId === undefined) { return []; }
  return await db
    .selectFrom("actor_lore_entries",)
    .select(ACTOR_COLUMNS,)
    .where("actor_id", "=", opts.actorId,)
    .orderBy("sort_order", "asc",)
    .orderBy("insertion_order", "asc",)
    .limit(limit,)
    .execute();
}

/**
 * Case-insensitive keyword search over name, keys and content in one scope.
 * LIKE metacharacters in the query are escaped, so `%`/`_` match literally.
 * @param db
 * @param opts scope (exactly one of `worldId` / `actorId`) plus a non-empty query
 * @returns matching rows in the same order as {@link listLoreEntries}
 */
export async function searchLoreEntries(
  db: Kysely<DB>,
  opts: LoreQueryOpts & { query: string },
): Promise<LoreEntryRow[]> {
  const pattern = containsPattern(opts.query,);
  const limit = limitOf(opts,);
  if (opts.worldId !== undefined) {
    const rows = await db
      .selectFrom("world_lore_entries",)
      .select(WORLD_COLUMNS,)
      .where("world_id", "=", opts.worldId,)
      .where((eb,) => worldOr(eb, pattern,))
      .orderBy("sort_order", "asc",)
      .limit(limit,)
      .execute();

    return rows.map((r,) => ({ ...r, actor_id: null, }));
  }

  if (opts.actorId === undefined) { return []; }
  return await db
    .selectFrom("actor_lore_entries",)
    .select(ACTOR_COLUMNS,)
    .where("actor_id", "=", opts.actorId,)
    .where((eb,) => actorOr(eb, pattern,))
    .orderBy("sort_order", "asc",)
    .limit(limit,)
    .execute();
}

/** Minimal locator used to authorize before a full row is fetched. */
export interface LoreEntryRef {
  id: string;
  world_id: string | null;
  actor_id: string | null;
}

/**
 * Resolve where an entry lives without fetching its content.
 * @param db
 * @param source which lore table to look in
 * @param id entry id
 * @returns the id/world/actor reference, or null when absent
 */
export async function getLoreEntryRef(
  db: Kysely<DB>,
  source: LoreSource,
  id: string,
): Promise<LoreEntryRef | null> {
  if (source === "world") {
    const row = await db
      .selectFrom("world_lore_entries",)
      .select(["id", "world_id",],)
      .where("id", "=", id,)
      .executeTakeFirst();

    return row ? { id: row.id, world_id: row.world_id, actor_id: null, } : null;
  }

  const row = await db
    .selectFrom("actor_lore_entries",)
    .select(["id", "world_id", "actor_id",],)
    .where("id", "=", id,)
    .executeTakeFirst();

  return row ?? null;
}

/**
 * Full row for an already-authorized reference.
 * @param db
 * @param source which lore table to read
 * @param id entry id
 * @returns the entry, or null when it vanished between ref and fetch
 */
export async function getLoreEntry(
  db: Kysely<DB>,
  source: LoreSource,
  id: string,
): Promise<LoreEntryRow | null> {
  if (source === "world") {
    const row = await db
      .selectFrom("world_lore_entries",)
      .select(WORLD_COLUMNS,)
      .where("id", "=", id,)
      .executeTakeFirst();

    return row ? { ...row, actor_id: null, } : null;
  }

  const row = await db
    .selectFrom("actor_lore_entries",)
    .select(ACTOR_COLUMNS,)
    .where("id", "=", id,)
    .executeTakeFirst();

  return row ?? null;
}
