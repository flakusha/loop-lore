// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 529
// Cohesive message-tier provider: exact/keyword/token share one FTS query builder and row shape.
/**
 * Message tier providers — DB-backed `exact`, `keyword`, and `token`.
 *
 * `keyword` reuses the route's FTS5 query builder
 * (`src/search/query.ts:buildFtsQuery`) and the `messages_fts`
 * table from `parts/016_fts.ts`; `token` serves client-pre-encrypted rows
 * via `message_search_tokens`. Authz mirrors the route: chat participants,
 * chat creators, co-owners, and admins — enforced in SQL, not by importing
 * route code. Archived/hidden rows are excluded by default; DSL predicates
 * are ANDed into every tier before limiting.
 */
import { type Kysely, type RawBuilder, sql, } from "kysely";
import { isUsableEncryptionSecret, } from "../../crypto/user-secret";
import type { DB, } from "../../db";
import { DSL_FIELDS, type DslClause, type DslNotice, type DslOperator, } from "../dsl";
import { deriveSearchTokens, } from "../encrypted-tokens";
import { buildFtsQuery, escapeLike, } from "../query";
import { bm25ToScore, } from "../rank";
import { matchMessageIdsByTokens, } from "../token-store";
import type { SearchHit, SearchScope, TierProvider, } from "../types";

/** Payload carried on message hits. Plaintext is null for encrypted rows. */
export interface MessageHit {
  /** messages.id. */
  messageId: string;
  /** Owning chat. */
  chatId: string;
  /** Sender role. */
  role: string;
  /** FTS-indexed mirror; null for client-pre-encrypted rows. */
  contentPlaintext: string | null;
  /** Highlight snippet for keyword hits; absent otherwise. */
  snippet?: string;
  /** messages.created_at. */
  createdAt: string;
}

type MessageEqColumn = "content_type" | "visibility" | "status" | "role" | "model_id" | "provider" | "parent_id";

/** One compiled message DSL predicate, after name/id resolution. */
export type MessageDslCondition =
  | { field: "eq"; column: MessageEqColumn; value: string; negated: boolean }
  | { field: "chat"; ids: string[]; negated: boolean }
  | { field: "author"; ids: string[]; negated: boolean }
  | { field: "participant"; ids: string[]; negated: boolean }
  | { field: "date"; column: "created_at" | "edited_at"; operator: DslOperator; values: string[]; negated: boolean }
  | { field: "has"; value: "media" | "link"; negated: boolean }
  | { field: "never" };

/** Compiled message DSL filters, ready for provider application. */
export interface MessageDslFilter {
  conditions: MessageDslCondition[];
}

/** Options for {@link createMessageProviders}. */
export interface MessageProviderOptions {
  /**
   * Load the owner's `users.encryption_secret` for the token tier.
   * Defaults to a `users` lookup keyed by the scope owner; a user with no
   * usable secret resolves to null, so the token tier yields no hits rather
   * than throwing. Tests override it to inject an out-of-band key.
   */
  resolveKey?: (userId: string,) => Promise<string | null>;
  /** U15/P-5 keyword-tier sort: "rank" (default, bm25 asc) or "newest". */
  sort?: "rank" | "newest";
  /** U15 show-more offset (rows skipped after ordering). */
  offset?: number;
}

/**
 * Production key resolver: read `users.encryption_secret` for the scope owner.
 * @param db - typed Kysely instance
 * @param userId - scope owner
 * @returns the stored hex secret, or null when absent/malformed.
 */
async function loadEncryptionSecret(db: Kysely<DB>, userId: string,): Promise<string | null> {
  const row = await db
    .selectFrom("users",)
    .select("encryption_secret",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  const secret = row?.encryption_secret ?? null;
  return isUsableEncryptionSecret(secret,) ? secret : null;
}

interface MessageRow {
  id: string;
  chat_id: string;
  role: string;
  content_plaintext: string | null;
  created_at: string;
}

function messageDslFilter(value: unknown,): MessageDslFilter | undefined {
  if (typeof value !== "object" || value === null || !("conditions" in value)) { return undefined; }
  if (!Array.isArray(value.conditions,)) { return undefined; }
  return { conditions: value.conditions as MessageDslCondition[], };
}

function negatePredicate(predicate: RawBuilder<boolean>, negated: boolean,): RawBuilder<boolean> {
  return negated ? sql<boolean>`NOT COALESCE((${predicate}), 0)` : predicate;
}

function sqlIdList(ids: string[],): RawBuilder<unknown> {
  return sql.join(ids.map((id,) => sql`${id}`), sql`, `,);
}

function likePattern(value: string,): string {
  return `%${escapeLike(value,)}%`;
}

function messageEqPredicate(column: MessageEqColumn, value: string,): RawBuilder<boolean> {
  switch (column) {
    case "content_type":
      return sql<boolean>`m.content_type = ${value}`;
    case "visibility":
      return sql<boolean>`m.visibility = ${value}`;
    case "status":
      return sql<boolean>`m.status = ${value}`;
    case "role":
      return sql<boolean>`m.role = ${value}`;
    case "model_id":
      return sql<boolean>`m.model_id = ${value}`;
    case "provider":
      return sql<boolean>`m.provider = ${value}`;
    case "parent_id":
      return sql<boolean>`m.parent_id = ${value}`;
  }
}

/** Build SQL predicates for compiled message DSL conditions. */
export function buildMessageDslPredicates(filter: MessageDslFilter,): RawBuilder<boolean>[] {
  const predicates: RawBuilder<boolean>[] = [];
  for (const condition of filter.conditions) {
    let predicate: RawBuilder<boolean>;
    switch (condition.field) {
      case "eq":
        predicate = messageEqPredicate(condition.column, condition.value,);
        break;
      case "chat":
        predicate = sql<boolean>`m.chat_id IN (${sqlIdList(condition.ids,)})`;
        break;
      case "author":
        predicate = sql<boolean>`m.actor_id IN (${sqlIdList(condition.ids,)})`;
        break;
      case "participant":
        predicate = sql<boolean>`m.chat_id IN (
          SELECT chat_id FROM chat_participants WHERE actor_id IN (${sqlIdList(condition.ids,)})
        )`;

        break;
      case "date": {
        const expr = condition.column === "created_at"
          ? sql<string>`substr(m.created_at, 1, 10)`
          : sql<string>`substr(m.edited_at, 1, 10)`;

        const first = condition.values[0] ?? "";
        switch (condition.operator) {
          case "eq":
            predicate = sql<boolean>`${expr} = ${first}`;
            break;
          case "gt":
            predicate = sql<boolean>`${expr} > ${first}`;
            break;
          case "gte":
            predicate = sql<boolean>`${expr} >= ${first}`;
            break;
          case "lt":
            predicate = sql<boolean>`${expr} < ${first}`;
            break;
          case "lte":
            predicate = sql<boolean>`${expr} <= ${first}`;
            break;
          case "range":
            predicate = sql<boolean>`${expr} >= ${first} AND ${expr} <= ${condition.values[1] ?? ""}`;
            break;
        }

        break;
      }

      case "has":
        predicate = condition.value === "link"
          ? sql<boolean>`m.content_plaintext LIKE '%://%'`
          : sql<boolean>`(
            (m.attachments IS NOT NULL AND TRIM(m.attachments) NOT IN ('', '[]', 'null'))
            OR EXISTS (
              SELECT 1 FROM asset_links dsl_al
              WHERE dsl_al.entity_type = 'message'
                AND dsl_al.entity_id = m.id
                AND dsl_al.archived_at IS NULL
            )
          )`;

        break;
      case "never":
        predicate = sql<boolean>`1 = 0`;
        break;
    }

    predicates.push(negatePredicate(predicate, condition.field === "never" ? false : condition.negated,),);
  }

  return predicates;
}

/** Live moderation ban/block for this user on this chat (O-1 / canonical access.ts). */
function chatModerationBlockedSql(userId: string, nowIso: string,): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM moderation_actions ma
    WHERE ma.target_user_id = ${userId}
      AND ma.deleted_at IS NULL
      AND ma.action_type IN ('ban', 'block')
      AND (ma.scope = 'global' OR (ma.scope = 'chat' AND ma.scope_id = chats.id))
      AND (ma.expires_at IS NULL OR ma.expires_at > ${nowIso})
  )`;
}

function visibleChatsSql(userId: string | null, isAdmin: boolean,): RawBuilder<boolean> {
  if (isAdmin) { return sql<boolean>`1 = 1`; }
  if (userId === null) { return sql<boolean>`1 = 0`; }
  const nowIso = new Date().toISOString();
  const blocked = chatModerationBlockedSql(userId, nowIso,);
  return sql<boolean>`(
    chats.created_by = ${userId}
    OR chats.id IN (SELECT chat_id FROM chat_owners WHERE user_id = ${userId})
    OR (
      chats.id IN (SELECT chat_id FROM chat_participants WHERE actor_id = ${userId})
      AND NOT ${blocked}
    )
    OR (
      chats.visibility IN ('public', 'unlisted')
      AND NOT EXISTS (SELECT 1 FROM chat_participants cp WHERE cp.chat_id = chats.id AND cp.actor_id = ${userId})
    )
  )`;
}

/** Cap on name-resolution id lists (unbounded %LIKE% scans, dbperf review). */
const DSL_RESOLVE_CAP = 100;

async function resolveMessageChats(
  database: Kysely<DB>,
  value: string,
  userId: string | null,
  isAdmin: boolean,
): Promise<string[]> {
  const rows = await database
    .selectFrom("chats",)
    .select("chats.id as id",)
    .where(visibleChatsSql(userId, isAdmin,),)
    .where(sql<boolean>`(chats.id = ${value} OR chats.name LIKE ${likePattern(value,)} ESCAPE '\\')`,)
    .limit(DSL_RESOLVE_CAP,)
    .execute();

  return rows.map((row,) => row.id);
}

async function resolveMessageActors(
  database: Kysely<DB>,
  value: string,
  kind: "author" | "participant",
  userId: string | null,
  isAdmin: boolean,
): Promise<string[]> {
  const actorFilter = value === "me"
    ? sql<boolean>`(actors.user_id = ${userId ?? ""} OR actors.id = ${userId ?? ""})`
    : sql<boolean>`(
      actors.id = ${value}
      OR actors.user_id = ${value}
      OR actors.display_name LIKE ${likePattern(value,)} ESCAPE '\\'
      OR actors.user_id IN (SELECT id FROM users WHERE username = ${value})
    )`;

  if (kind === "participant") {
    const rows = await database
      .selectFrom("actors",)
      .innerJoin("chat_participants", "chat_participants.actor_id", "actors.id",)
      .innerJoin("chats", "chats.id", "chat_participants.chat_id",)
      .select("actors.id as id",)
      .distinct()
      .where(visibleChatsSql(userId, isAdmin,),)
      .where(actorFilter,)
      .limit(DSL_RESOLVE_CAP,)
      .execute();

    return rows.map((row,) => row.id);
  }

  const rows = await database
    .selectFrom("actors",)
    .innerJoin("messages", "messages.actor_id", "actors.id",)
    .innerJoin("chats", "chats.id", "messages.chat_id",)
    .select("actors.id as id",)
    .distinct()
    .where(visibleChatsSql(userId, isAdmin,),)
    .where("messages.archived_at", "is", null,)
    .where("messages.hidden_by", "is", null,)
    .where(actorFilter,)
    .limit(DSL_RESOLVE_CAP,)
    .execute();

  return rows.map((row,) => row.id);
}

/**
 * Compile parsed message DSL clauses into a typed filter.
 * Unresolved names/ids produce an `unresolved-value` notice and an
 * unsatisfiable predicate; no existence oracle is exposed.
 * @param database - typed Kysely instance
 * @param clauses - parsed DSL clauses
 * @param userId - caller id (null for unknown)
 * @param isAdmin - admin bypass for visibility-scoped resolution
 * @returns compiled filter + additive notices
 */
export async function compileMessageClauses(
  database: Kysely<DB>,
  clauses: DslClause[],
  userId: string | null,
  isAdmin = false,
): Promise<{ filter: MessageDslFilter; notices: DslNotice[] }> {
  const conditions: MessageDslCondition[] = [];
  const notices: DslNotice[] = [];
  const unresolved = (field: string,): void => {
    notices.push({ code: "unresolved-value", field, surface: "messages", },);
    conditions.push({ field: "never", },);
  };

  for (const clause of clauses) {
    if (clause.field === "in") { continue; }
    const support = DSL_FIELDS[clause.field]?.surfaces.messages;
    if (support === undefined || support.status === "missing") { continue; }
    const value = clause.values[0]?.raw ?? "";
    switch (clause.field) {
      case "type":
        conditions.push({ field: "eq", column: "content_type", value: value.toLowerCase(), negated: clause.negated, },);
        break;
      case "visibility":
      case "status":
      case "role":
        conditions.push({ field: "eq", column: clause.field, value: value.toLowerCase(), negated: clause.negated, },);
        break;
      case "model":
        conditions.push({ field: "eq", column: "model_id", value, negated: clause.negated, },);
        break;
      case "provider":
        conditions.push({ field: "eq", column: "provider", value, negated: clause.negated, },);
        break;
      case "parent":
        conditions.push({ field: "eq", column: "parent_id", value, negated: clause.negated, },);
        break;
      case "author": {
        const ids = await resolveMessageActors(database, value, "author", userId, isAdmin,);
        if (ids.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "author", ids, negated: clause.negated, },);
        break;
      }

      case "participant": {
        const ids = await resolveMessageActors(database, value, "participant", userId, isAdmin,);
        if (ids.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "participant", ids, negated: clause.negated, },);
        break;
      }

      case "in-chat": {
        const ids = await resolveMessageChats(database, value, userId, isAdmin,);
        if (ids.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "chat", ids, negated: clause.negated, },);
        break;
      }

      case "created":
      case "edited": {
        const dates = clause.values.map((v,) => v.date ?? v.raw).filter((d,) => d !== "");
        if (dates.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({
          field: "date",
          column: clause.field === "created" ? "created_at" : "edited_at",
          operator: clause.operator,
          values: dates,
          negated: clause.negated,
        },);

        break;
      }

      case "has": {
        const normalized = value.toLowerCase();
        if (normalized !== "media" && normalized !== "link") {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "has", value: normalized, negated: clause.negated, },);
        break;
      }

      default:
        break;
    }
  }

  return { filter: { conditions, }, notices, };
}

/**
 * Build the access predicate shared by all message tiers: the row's chat
 * must be visible to the searching user (participant/owner/creator/admin, or
 * public/unlisted per O-2) and not moderation-blocked for participants (O-1),
 * optionally pinned to one chat, and archived/hidden rows are excluded by
 * default.
 * @param scope
 */
function accessWhere(scope: Extract<SearchScope, { kind: "messages" }>,): RawBuilder<boolean> {
  const parts: RawBuilder<boolean>[] = [];
  if (scope.isAdmin !== true) {
    if (scope.userId === null) {
      parts.push(sql<boolean>`1 = 0`,);
    } else {
      const nowIso = new Date().toISOString();
      parts.push(sql<boolean>`EXISTS (
        SELECT 1 FROM chats c
        WHERE c.id = m.chat_id
          AND (
            c.created_by = ${scope.userId}
            OR c.id IN (SELECT chat_id FROM chat_owners WHERE user_id = ${scope.userId})
            OR (
              c.id IN (SELECT chat_id FROM chat_participants WHERE actor_id = ${scope.userId})
              AND NOT EXISTS (
                SELECT 1 FROM moderation_actions ma
                WHERE ma.target_user_id = ${scope.userId}
                  AND ma.deleted_at IS NULL
                  AND ma.action_type IN ('ban', 'block')
                  AND (ma.scope = 'global' OR (ma.scope = 'chat' AND ma.scope_id = c.id))
                  AND (ma.expires_at IS NULL OR ma.expires_at > ${nowIso})
              )
            )
            OR (
              c.visibility IN ('public', 'unlisted')
              AND NOT EXISTS (SELECT 1 FROM chat_participants cp WHERE cp.chat_id = c.id AND cp.actor_id = ${scope.userId})
            )
          )
      )`,);
    }
  }

  if (scope.chatId !== undefined) { parts.push(sql<boolean>`m.chat_id = ${scope.chatId}`,); }
  parts.push(sql<boolean>`m.archived_at IS NULL AND m.hidden_by IS NULL`,);
  return sql.join(parts, sql` AND `,);
}

function dslWhere(
  query: { filters?: Record<string, unknown> },
): { filter?: MessageDslFilter; clause: RawBuilder<boolean> } {
  const filter = messageDslFilter(query.filters?.messageDsl,);
  if (filter === undefined) { return { clause: sql<boolean>`1 = 1`, }; }
  const predicates = buildMessageDslPredicates(filter,);
  if (predicates.length === 0) { return { filter, clause: sql<boolean>`1 = 1`, }; }
  return { filter, clause: sql<boolean>`${sql.join(predicates, sql` AND `,)}`, };
}

function toHit(row: MessageRow, score: number, snippet?: string,): SearchHit<MessageHit> {
  return {
    id: row.id,
    score,
    source: "fts",
    payload: {
      messageId: row.id,
      chatId: row.chat_id,
      role: row.role,
      contentPlaintext: row.content_plaintext,
      snippet,
      createdAt: row.created_at,
    },
  };
}

/**
 * Create DB-backed message tier providers.
 * @param db - typed Kysely instance
 * @param opts - optional key resolver override; defaults to the `users` lookup
 * @returns exact/keyword/token providers for the service
 */
export function createMessageProviders(
  db: Kysely<DB>,
  opts?: MessageProviderOptions,
): { exact: TierProvider<MessageHit>; keyword: TierProvider<MessageHit>; token: TierProvider<MessageHit> } {
  const resolveKey = opts?.resolveKey ?? ((userId: string,) => loadEncryptionSecret(db, userId,));
  const sortNewest = opts?.sort === "newest";
  const offset = Math.max(0, Math.floor(opts?.offset ?? 0,),);
  const exact: TierProvider<MessageHit> = async (query, scope,) => {
    if (scope.kind !== "messages") { return []; }
    const access = accessWhere(scope,);
    const { clause, } = dslWhere(query,);
    const rows = await sql<MessageRow>`
      SELECT m.id, m.chat_id, m.role, m.content_plaintext, m.created_at
      FROM messages m WHERE m.id = ${query.q} AND ${access} AND ${clause} LIMIT 1
    `.execute(db,);

    const row = rows.rows[0];
    if (row === undefined) { return []; }
    return [{ ...toHit(row, 1,), source: "db", },];
  };

  const keyword: TierProvider<MessageHit> = async (query, scope,) => {
    if (scope.kind !== "messages") { return []; }
    const ftsQuery = buildFtsQuery(query.q,);
    const access = accessWhere(scope,);
    const { filter, clause, } = dslWhere(query,);
    const topK = query.topK ?? 20;
    if (ftsQuery === "") {
      if (filter === undefined) { return []; }
      if ((query.minScore ?? 0) > 1) { return []; }
      const rows = await sql<MessageRow>`
        SELECT m.id, m.chat_id, m.role, m.content_plaintext, m.created_at
        FROM messages m
        WHERE ${access} AND ${clause}
        ORDER BY m.created_at DESC, m.id DESC LIMIT ${topK} OFFSET ${offset}
      `.execute(db,);

      return rows.rows.map((row,) => ({ ...toHit(row, 1,), source: "db", }));
    }

    const rows = await sql<MessageRow & { snippet: string; rank: number }>`
      SELECT m.id, m.chat_id, m.role, m.content_plaintext, m.created_at,
        snippet(messages_fts, 2, '<mark>', '</mark>', '…', 30) AS snippet,
        bm25(messages_fts) AS rank
      FROM messages_fts
      JOIN messages m ON m.id = messages_fts.message_id
      WHERE messages_fts MATCH ${ftsQuery} AND ${access} AND ${clause}
      ORDER BY ${
      sortNewest ? sql`m.created_at DESC, m.id DESC` : sql`rank ASC, m.id ASC`
    } LIMIT ${topK} OFFSET ${offset}
    `.execute(db,);

    return rows.rows.map((row,) => toHit(row, bm25ToScore(-row.rank,), row.snippet,));
  };

  const token: TierProvider<MessageHit> = async (query, scope,) => {
    if (scope.kind !== "messages") { return []; }
    const key = await resolveKey(scope.userId,);
    if (key === null) { return []; }
    const tokens = await deriveSearchTokens(query.q, key,);
    const topK = query.topK ?? 20;
    const matches = await matchMessageIdsByTokens(db, tokens, scope.userId, topK,);
    if (matches.length === 0) { return []; }
    const access = accessWhere(scope,);
    const { clause, } = dslWhere(query,);
    const ids = matches.map((m,) => m.messageId);
    // Bound parameters, never string-joined (kysely dynamic-IN pattern).
    const idList = sql.join(ids.map((id,) => sql`${id}`),);
    const rows = await sql<MessageRow>`
      SELECT m.id, m.chat_id, m.role, m.content_plaintext, m.created_at
      FROM messages m WHERE m.id IN (${idList}) AND ${access} AND ${clause}
    `.execute(db,);

    const byId = new Map(rows.rows.map((row,) => [row.id, row,]),);
    const ceiling = matches[0]?.hits ?? 1;
    const hits: SearchHit<MessageHit>[] = [];
    for (const match of matches) {
      const row = byId.get(match.messageId,);
      if (row !== undefined) {
        hits.push({ ...toHit(row, match.hits / ceiling,), source: "token", encryptedMatch: true, },);
      }
    }

    return hits;
  };

  return { exact, keyword, token, };
}

/**
 * U15 count: filtered pre-limit total for the keyword tier, under the
 * identical access predicate + DSL predicates as the hits query
 * (browse semantics when the FTS query is empty). Returns 0 for the
 * term-less, predicate-less case, matching the keyword tier's [].
 * @param db - typed Kysely instance
 * @param opts - query text + scope + DSL filter
 * @returns matching row count
 */
export async function countMessageKeywordMatches(
  db: Kysely<DB>,
  opts: {
    q: string;
    userId: string;
    chatId?: string;
    isAdmin?: boolean;
    dsl?: MessageDslFilter;
  },
): Promise<number> {
  const ftsQuery = buildFtsQuery(opts.q,);
  const predicates = opts.dsl === undefined ? [] : buildMessageDslPredicates(opts.dsl,);
  if (ftsQuery === "" && predicates.length === 0) { return 0; }
  const access = accessWhere({ kind: "messages", userId: opts.userId, chatId: opts.chatId, isAdmin: opts.isAdmin, },);
  const clause = predicates.length === 0 ? sql<boolean>`1 = 1` : sql<boolean>`${sql.join(predicates, sql` AND `,)}`;
  const rows = ftsQuery === ""
    ? await sql<{ total: number }>`
        SELECT COUNT(*) AS total FROM messages m WHERE ${access} AND ${clause}
      `.execute(db,)
    : await sql<{ total: number }>`
        SELECT COUNT(*) AS total FROM messages_fts
        JOIN messages m ON m.id = messages_fts.message_id
        WHERE messages_fts MATCH ${ftsQuery} AND ${access} AND ${clause}
      `.execute(db,);

  return Number(rows.rows[0]?.total ?? 0,);
}
