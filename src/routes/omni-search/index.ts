// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/omni-search/
//
// Unified cross-surface search (GAP ticket TASK-1-0-0-gap-...): one route
// over chats + messages + assets + characters, reusing the shipped retrieval pieces.
// Permission gating is inherited from each surface, not re-implemented:
// chats — participant-or-creator visibility (participant-scoped INNER JOIN);
// messages — message providers' accessWhere (participant/creator/admin);
// assets — visibleAssetFilter via searchAssets (public/owned/shared, admins
// see all). TOCTOU: last-committed snapshot per surface; per-surface failure
// degrades to the remaining surfaces (Promise.allSettled).
import { type Context, Elysia, } from "elysia";
import { type Kysely, type RawBuilder, sql, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { rateLimitHeaders, } from "../../middleware/rate-limit";
import { searchAssets, searchMessages, } from "../../search";
import { DSL_FIELDS, type DslClause, type DslNotice, type DslSurface, parseDsl, } from "../../search/dsl";
import { compileAssetClauses, } from "../../search/providers/assets";
import { compileMessageClauses, } from "../../search/providers/messages";
import { escapeLike, } from "../../search/query";
import { suggestRateLimiter, suggestValues, } from "../../search/suggest";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import {
  ErrorCode,
  extractAuth,
  HttpStatus,
  jsonError,
  jsonResponse,
  requireUserId,
} from "../http-utils";
import {
  type HandlerOpts,
  OmniSearchQuery,
  OmniSearchResponse,
  OmniSuggestQuery,
  OmniSuggestResponse,
} from "./types";

export type { HandlerOpts, } from "./types";

interface CompiledFilters {
  predicates: RawBuilder<boolean>[];
  notices: DslNotice[];
}

interface ChatRowView {
  chatId: string;
  chatName: string;
  characterName: string | null;
  characterAvatar: string | null;
}

interface CharacterRowView {
  characterId: string;
  name: string;
  avatarAssetId: string | null;
}

interface OmniResponseInputs {
  query: string;
  chats: ChatRowView[];
  messages: Awaited<ReturnType<typeof searchMessages>>;
  assets: Awaited<ReturnType<typeof searchAssets>>;
  characters: CharacterRowView[];
  notices?: DslNotice[];
}

function eqPredicate(column: string, value: string,): RawBuilder<boolean> {
  return sql<boolean>`${sql.ref(column,)} = ${value}`;
}

function exactTextPredicate(column: string, value: string,): RawBuilder<boolean> {
  return sql<boolean>`${sql.ref(column,)} LIKE ${escapeLike(value,)} ESCAPE '\\'`;
}

function inIdPredicate(column: string, ids: string[],): RawBuilder<boolean> {
  const list = sql.join(ids.map((id,) => sql`${id}`), sql`, `,);
  return sql<boolean>`${sql.ref(column,)} IN (${list})`;
}

function negatePredicate(predicate: RawBuilder<boolean>, negated: boolean,): RawBuilder<boolean> {
  return negated ? sql<boolean>`NOT COALESCE((${predicate}), 0)` : predicate;
}

function datePredicate(column: string, clause: DslClause,): RawBuilder<boolean> {
  const expr = sql<string>`substr(${sql.ref(column,)}, 1, 10)`;
  const first = clause.values[0]?.date ?? "";
  switch (clause.operator) {
    case "eq":
      return sql<boolean>`${expr} = ${first}`;
    case "gt":
      return sql<boolean>`${expr} > ${first}`;
    case "gte":
      return sql<boolean>`${expr} >= ${first}`;
    case "lt":
      return sql<boolean>`${expr} < ${first}`;
    case "lte":
      return sql<boolean>`${expr} <= ${first}`;
    case "range": {
      const second = clause.values[1]?.date ?? "";
      return sql<boolean>`${expr} >= ${first} AND ${expr} <= ${second}`;
    }
  }

  return sql<boolean>`1 = 0`;
}

function clausesForSurface(clauses: DslClause[], surface: DslSurface,): DslClause[] {
  return clauses.filter((clause,) => {
    if (clause.field === "in") { return false; }
    const support = DSL_FIELDS[clause.field]?.surfaces[surface];
    return support !== undefined && support.status !== "missing";
  },);
}

async function resolveChatOwners(database: Kysely<DB>, callerId: string, value: string,): Promise<string[]> {
  if (value === "me") { return [callerId,]; }
  const rows = await database
    .selectFrom("chats",)
    .innerJoin("chat_participants", "chat_participants.chat_id", "chats.id",)
    .select("chats.created_by as ownerId",)
    .distinct()
    .where("chat_participants.actor_id", "=", callerId,)
    .where("chats.is_pinned", "!=", "archived",)
    .where(
      sql<boolean>`chats.created_by = ${value} OR chats.created_by IN (SELECT id FROM users WHERE username = ${value})`,
    )
    .execute();

  return rows.map((row,) => row.ownerId);
}

async function resolveActorOwners(database: Kysely<DB>, callerId: string, value: string,): Promise<string[]> {
  if (value === "me") { return [callerId,]; }
  const rows = await database
    .selectFrom("actors",)
    .select("actors.owner_id as ownerId",)
    .distinct()
    .where((eb,) => eb("actors.owner_id", "=", callerId,).or("actors.owner_id", "is", null,))
    .where(
      sql<boolean>`actors.owner_id = ${value} OR actors.owner_id IN (SELECT id FROM users WHERE username = ${value})`,
    )
    .execute();

  return rows
    .map((row,) => row.ownerId)
    .filter((id,): id is string => id !== null);
}

async function resolveChatParticipants(database: Kysely<DB>, callerId: string, value: string,): Promise<string[]> {
  const rows = await database
    .selectFrom("actors",)
    .innerJoin("chat_participants", "chat_participants.actor_id", "actors.id",)
    .innerJoin("chats", "chats.id", "chat_participants.chat_id",)
    .leftJoin("users", "users.id", "actors.user_id",)
    .select("actors.id as actorId",)
    .distinct()
    .where("chats.is_pinned", "!=", "archived",)
    .where(
      sql<
        boolean
      >`EXISTS (SELECT 1 FROM chat_participants viewer WHERE viewer.chat_id = chats.id AND viewer.actor_id = ${callerId})`,
    )
    .where(
      value === "me"
        ? sql<boolean>`(actors.id = ${callerId} OR actors.user_id = ${callerId})`
        : sql<boolean>`(actors.id = ${value} OR actors.user_id = ${value}
            OR users.id = ${value} OR users.username = ${value}
            OR actors.display_name LIKE ${escapeLike(value,)} ESCAPE '\\')`,
    )
    .execute();

  return rows.map((row,) => row.actorId);
}

async function compileChatClauses(
  database: Kysely<DB>,
  clauses: DslClause[],
  userId: string,
): Promise<CompiledFilters> {
  const predicates: RawBuilder<boolean>[] = [];
  const notices: DslNotice[] = [];
  for (const clause of clausesForSurface(clauses, "chats",)) {
    const value = clause.values[0]?.raw ?? "";
    if (clause.field === "created" || clause.field === "edited") {
      const column = clause.field === "created" ? "chats.created_at" : "chats.updated_at";
      predicates.push(negatePredicate(datePredicate(column, clause,), clause.negated,),);
      continue;
    }

    if (
      clause.field === "type" || clause.field === "mode" || clause.field === "visibility" || clause.field === "parent"
    ) {
      const column = clause.field === "type"
        ? "chats.type"
        : clause.field === "mode"
        ? "chats.mode"
        : clause.field === "visibility"
        ? "chats.visibility"
        : "chats.parent_chat_id";

      predicates.push(negatePredicate(eqPredicate(column, value,), clause.negated,),);
      continue;
    }

    if (clause.field === "created-by") {
      const ids = await resolveChatOwners(database, userId, value,);
      if (ids.length === 0) {
        notices.push({ code: "unresolved-value", field: clause.field, surface: "chats", },);
        predicates.push(sql<boolean>`1 = 0`,);
        continue;
      }

      predicates.push(negatePredicate(inIdPredicate("chats.created_by", ids,), clause.negated,),);
      continue;
    }

    if (clause.field === "participant") {
      const ids = await resolveChatParticipants(database, userId, value,);
      if (ids.length === 0) {
        notices.push({ code: "unresolved-value", field: clause.field, surface: "chats", },);
        predicates.push(sql<boolean>`1 = 0`,);
        continue;
      }

      const list = sql.join(ids.map((id,) => sql`${id}`), sql`, `,);
      const exists = sql<
        boolean
      >`EXISTS (SELECT 1 FROM chat_participants dsl_p WHERE dsl_p.chat_id = chats.id AND dsl_p.actor_id IN (${list}))`;

      predicates.push(negatePredicate(exists, clause.negated,),);
    }
  }

  return { predicates, notices, };
}

async function compileCharacterClauses(
  database: Kysely<DB>,
  clauses: DslClause[],
  userId: string,
): Promise<CompiledFilters> {
  const predicates: RawBuilder<boolean>[] = [];
  const notices: DslNotice[] = [];
  for (const clause of clausesForSurface(clauses, "characters",)) {
    const value = clause.values[0]?.raw ?? "";
    if (clause.field === "created" || clause.field === "edited") {
      const column = clause.field === "created" ? "actors.created_at" : "actors.updated_at";
      predicates.push(negatePredicate(datePredicate(column, clause,), clause.negated,),);
      continue;
    }

    if (clause.field === "type" || clause.field === "visibility") {
      const column = clause.field === "type" ? "actors.actor_type" : "actors.visibility";
      predicates.push(negatePredicate(eqPredicate(column, value,), clause.negated,),);
      continue;
    }

    if (clause.field === "name") {
      predicates.push(negatePredicate(exactTextPredicate("actors.display_name", value,), clause.negated,),);
      continue;
    }

    if (clause.field === "owner" || clause.field === "created-by") {
      const ids = await resolveActorOwners(database, userId, value,);
      if (ids.length === 0) {
        notices.push({ code: "unresolved-value", field: clause.field, surface: "characters", },);
        predicates.push(sql<boolean>`1 = 0`,);
        continue;
      }

      predicates.push(negatePredicate(inIdPredicate("actors.owner_id", ids,), clause.negated,),);
      continue;
    }

    if (clause.field === "has") {
      if (value.toLowerCase() === "avatar") {
        predicates.push(negatePredicate(sql<boolean>`actors.avatar_asset_id IS NOT NULL`, clause.negated,),);
      } else {
        notices.push({ code: "unresolved-value", field: clause.field, surface: "characters", },);
        predicates.push(sql<boolean>`1 = 0`,);
      }
    }
  }

  return { predicates, notices, };
}

function buildResponse(input: OmniResponseInputs,): Record<string, unknown> {
  const body = {
    query: input.query,
    chats: input.chats.map((row,) => ({
      chatId: row.chatId,
      chatName: row.chatName,
      characterName: row.characterName ?? "",
      characterAvatar: row.characterAvatar ?? null,
    })),
    messages: input.messages.map((hit,) => ({
      messageId: hit.payload.messageId,
      chatId: hit.payload.chatId,
      snippet: hit.payload.snippet ?? "",
    })),
    assets: input.assets.map((hit,) => ({
      assetId: hit.payload.assetId,
      filename: hit.payload.filename,
      matchScore: hit.score,
    })),
    characters: input.characters.map((row,) => ({
      characterId: row.characterId,
      name: row.name,
      avatarAssetId: row.avatarAssetId ?? null,
    })),
  };

  return input.notices !== undefined && input.notices.length > 0 ? { ...body, notices: input.notices, } : body;
}

/**
 * @param opts
 * @param prefix
 * @returns Elysia plugin carrying GET `<prefix>/search`.
 */
export function omniSearchRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "omni-search", },)
      .get(
        `${prefix}/search`,
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const { userRole, } = extractAuth(ctx,);
          const query = ctx.query as typeof OmniSearchQuery.static;
          const q = query.q.trim();
          const limit = Math.min(Math.max(1, Math.floor(query.limit ?? 10,),), 50,);

          if (q === "") {
            return jsonResponse({ query: q, chats: [], messages: [], assets: [], characters: [], },);
          }

          const parsed = parseDsl(q,);
          if (parsed.mode === "plain") {
            const like = `%${escapeLike(q,)}%`;
            const [chats, messages, assets, characters,] = await Promise.allSettled([
              database
                .selectFrom("chats",)
                .innerJoin("chat_participants", "chat_participants.chat_id", "chats.id",)
                .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
                .select([
                  "chats.id as chatId",
                  "chats.name as chatName",
                  "actors.display_name as characterName",
                  "actors.avatar_asset_id as characterAvatar",
                ],)
                .where("chat_participants.actor_id", "=", userId,)
                .where("chats.is_pinned", "!=", "archived",)
                .where((eb,) =>
                  eb.or([
                    sql`chats.name LIKE ${like} ESCAPE '\\'`.$castTo<boolean>(),
                    sql`actors.display_name LIKE ${like} ESCAPE '\\'`.$castTo<boolean>(),
                  ],)
                )
                .groupBy("chats.id",)
                .orderBy("chats.updated_at", "desc",)
                .limit(limit,)
                .execute(),
              searchMessages(database, q, {
                userId,
                topK: limit,
                chatId: query.chatId,
                isAdmin: can(userRole, "admin.chat",),
              },),
              searchAssets(database, q, { userId, userRole, topK: limit, },),
              database
                .selectFrom("actors",)
                .select(["id as characterId", "display_name as name", "avatar_asset_id as avatarAssetId",],)
                .where((eb,) => eb("owner_id", "=", userId,).or("owner_id", "is", null,))
                .where(sql`display_name LIKE ${like} ESCAPE '\\'`.$castTo<boolean>(),)
                .orderBy("display_name", "asc",)
                .limit(limit,)
                .execute(),
            ],);

            const chatRows = chats.status === "fulfilled" ? chats.value : [];
            const messageHits = messages.status === "fulfilled" ? messages.value : [];
            const assetHits = assets.status === "fulfilled" ? assets.value : [];
            const characterRows = characters.status === "fulfilled" ? characters.value : [];

            getLogger().child({ module: "omni-search", },).info("Omni search", {
              q,
              chats: chatRows.length,
              messages: messageHits.length,
              assets: assetHits.length,
              characters: characterRows.length,
            },);

            return jsonResponse(
              buildResponse({
                query: q,
                chats: chatRows,
                messages: messageHits,
                assets: assetHits,
                characters: characterRows,
                ...(parsed.notices.length > 0 ? { notices: parsed.notices, } : {}),
              },),
            );
          }

          const allowedSurfaces = new Set(parsed.surfaces,);
          const freeQuery = parsed.terms.join(" ",);

          const runChats = async () => {
            const compiled = await compileChatClauses(database, parsed.clauses, userId,);
            const predicates = [...compiled.predicates,];
            if (freeQuery.length > 0) {
              const like = `%${escapeLike(freeQuery,)}%`;
              predicates.push(
                sql<boolean>`(chats.name LIKE ${like} ESCAPE '\\' OR actors.display_name LIKE ${like} ESCAPE '\\')`,
              );
            }

            let chatsQuery = database
              .selectFrom("chats",)
              .innerJoin("chat_participants", "chat_participants.chat_id", "chats.id",)
              .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
              .select([
                "chats.id as chatId",
                "chats.name as chatName",
                "actors.display_name as characterName",
                "actors.avatar_asset_id as characterAvatar",
              ],)
              .where("chat_participants.actor_id", "=", userId,)
              .where("chats.is_pinned", "!=", "archived",);

            for (const predicate of predicates) { chatsQuery = chatsQuery.where(predicate,); }
            const rows = await chatsQuery
              .groupBy("chats.id",)
              .orderBy("chats.updated_at", "desc",)
              .limit(limit,)
              .execute();

            return { rows, notices: compiled.notices, };
          };

          const runCharacters = async () => {
            const compiled = await compileCharacterClauses(database, parsed.clauses, userId,);
            let actorsQuery = database
              .selectFrom("actors",)
              .select(["id as characterId", "display_name as name", "avatar_asset_id as avatarAssetId",],)
              .where((eb,) => eb("owner_id", "=", userId,).or("owner_id", "is", null,));

            if (freeQuery.length > 0) {
              const like = `%${escapeLike(freeQuery,)}%`;
              actorsQuery = actorsQuery.where(sql<boolean>`actors.display_name LIKE ${like} ESCAPE '\\'`,);
            }

            for (const predicate of compiled.predicates) { actorsQuery = actorsQuery.where(predicate,); }
            const rows = await actorsQuery.orderBy("display_name", "asc",).limit(limit,).execute();
            return { rows, notices: compiled.notices, };
          };

          const runMessages = async () => {
            const messageAdmin = can(userRole, "admin.chat",);
            const compiled = await compileMessageClauses(database, parsed.clauses, userId, messageAdmin,);
            const rows = await searchMessages(database, freeQuery, {
              userId,
              topK: limit,
              chatId: query.chatId,
              isAdmin: messageAdmin,
              dsl: compiled.filter,
            },);

            return { rows, notices: compiled.notices, };
          };

          const runAssets = async () => {
            const compiled = await compileAssetClauses(
              database,
              parsed.clauses,
              userId,
              can(userRole, "admin.character",),
            );

            const rows = await searchAssets(database, freeQuery, {
              userId,
              userRole,
              topK: limit,
              dsl: compiled.filter,
            },);

            return { rows, notices: compiled.notices, };
          };

          const skipped = Promise.resolve({ rows: [], notices: [] as DslNotice[], },);
          const [chats, messages, assets, characters,] = await Promise.allSettled([
            allowedSurfaces.has("chats",) ? runChats() : skipped,
            allowedSurfaces.has("messages",) ? runMessages() : skipped,
            allowedSurfaces.has("assets",) ? runAssets() : skipped,
            allowedSurfaces.has("characters",) ? runCharacters() : skipped,
          ],);

          const chatTask = chats.status === "fulfilled" ? chats.value : { rows: [], notices: [] as DslNotice[], };
          const messageTask = messages.status === "fulfilled"
            ? messages.value
            : { rows: [], notices: [] as DslNotice[], };

          const assetTask = assets.status === "fulfilled" ? assets.value : { rows: [], notices: [] as DslNotice[], };
          const characterTask = characters.status === "fulfilled"
            ? characters.value
            : { rows: [], notices: [] as DslNotice[], };

          const notices = [
            ...parsed.notices,
            ...chatTask.notices,
            ...messageTask.notices,
            ...assetTask.notices,
            ...characterTask.notices,
          ];

          getLogger().child({ module: "omni-search", },).info("Omni search", {
            q,
            chats: chatTask.rows.length,
            messages: messageTask.rows.length,
            assets: assetTask.rows.length,
            characters: characterTask.rows.length,
          },);

          return jsonResponse(
            buildResponse({
              query: q,
              chats: chatTask.rows,
              messages: messageTask.rows,
              assets: assetTask.rows,
              characters: characterTask.rows,
              notices,
            },),
          );
        },
        {
          query: OmniSearchQuery,
          response: {
            200: OmniSearchResponse,
            400: ErrorResponse,
            401: ErrorResponse,
          },
          detail: {
            summary: "Unified search",
            description: "One search surface over chats + messages + assets, " +
              "reusing the shipped retrieval pieces with per-surface permission gating.",
            tags: ["Search",],
          },
        },
      )
      .use(omniSuggestRoutes(opts, prefix,),)
  );
}

interface SuggestAuthContext {
  userId: string | null;
  userRole: string | null;
}

type SuggestCtx = Context & SuggestAuthContext;

/**
 * Suggest endpoint (slice U8). Mounted inside {@link omniSearchRoutes} so it
 * answers under the same live prefix; a separate plugin instance so its 400
 * mapping and failsoft codes never touch `/search`.
 *
 * OD-11: this path logs NOTHING — not counts, not terms, not errors.
 * @param opts
 * @param prefix
 * @returns Elysia plugin carrying GET `<prefix>/search/suggest`.
 */
export function omniSuggestRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "omni-suggest", },)
    .onError((ctx,) => {
      const status = ctx.code === "VALIDATION" ? 400 : 500;
      ctx.set.status = status;
      return {
        error: status === 400 ? "Validation failed" : "Internal server error",
        code: status === 400 ? "VALIDATION_ERROR" : "SERVER_ERROR",
      };
    },)
    .get(
      `${prefix}/search/suggest`,
      async (ctx,) => {
        const auth = ctx as unknown as SuggestCtx;
        const userId = requireUserId(auth,);
        if (typeof userId !== "string") { return userId; }

        // Suggest-only budget (120/min/user); `/search` is deliberately unlimited.
        const verdict = suggestRateLimiter.consume(userId,);
        if (!verdict.allowed) {
          const body = jsonError("Rate limit exceeded", HttpStatus.TooManyRequests, ErrorCode.TooManyRequests,);
          const headers = new Headers(body.headers,);
          for (const [name, value,] of Object.entries(rateLimitHeaders(verdict, verdict.resetSec,),)) {
            headers.set(name, value,);
          }

          return new Response(body.body, { status: body.status, headers, },);
        }

        const query = ctx.query as typeof OmniSuggestQuery.static;
        const suggestions = await suggestValues(database, {
          userId,
          isAdmin: can(auth.userRole, "admin.character",),
          field: query.field,
          surface: query.surface,
          q: query.q ?? "",
          limit: query.limit ?? 8,
        },);

        return jsonResponse({ suggestions, },);
      },
      {
        query: OmniSuggestQuery,
        response: {
          200: OmniSuggestResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          429: ErrorResponse,
        },
        detail: {
          summary: "Search suggestions",
          description: "Visibility-scoped DSL value suggestions. Never logged, never federated.",
          tags: ["Search",],
        },
      },
    );
}
