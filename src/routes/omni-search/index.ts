// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 667
// Cohesive route surface: search + suggest share auth, DSL parse and response shaping.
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
import { createHash, } from "node:crypto";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { canAccessNsfw, } from "../../middleware/nsfw-gate";
import { NSFW_RATINGS, } from "../../middleware/nsfw-gate/constants";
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

/** Caller identity + gate state the U0 actor arms need. */
interface ActorAccess {
  userId: string;
  isAdmin: boolean;
  nsfwAllowed: boolean;
}

/** Live moderation ban/block for this user on this chat (O-1 / canonical access.ts). */
function chatModerationBlockedPredicate(userId: string, nowIso: string,): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM moderation_actions ma
    WHERE ma.target_user_id = ${userId}
      AND ma.deleted_at IS NULL
      AND ma.action_type IN ('ban', 'block')
      AND (ma.scope = 'global' OR (ma.scope = 'chat' AND ma.scope_id = chats.id))
      AND (ma.expires_at IS NULL OR ma.expires_at > ${nowIso})
  )`;
}

/**
 * U0/N4 + O-1/O-2 — `checkChatAccess` parity: participant/owner/creator ∪
 * public/unlisted, minus banned/blocked participants. Admin bypasses.
 */
function visibleChatsPredicate(userId: string, isAdmin: boolean,): RawBuilder<boolean> {
  if (isAdmin) { return sql<boolean>`1 = 1`; }
  const nowIso = new Date().toISOString();
  const blocked = chatModerationBlockedPredicate(userId, nowIso,);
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

/**
 * U0/N1 — the detail-read rule (`characters/read.ts:47-48`) plus the owned
 * arm; the old `owner_id = caller OR owner_id IS NULL` arm is gone.
 */
function actorVisibilityPredicate(access: ActorAccess,): RawBuilder<boolean> {
  if (access.isAdmin) { return sql<boolean>`1 = 1`; }
  return sql<boolean>`(
    actors.visibility = 'public' OR actors.user_id = ${access.userId} OR actors.owner_id = ${access.userId}
  )`;
}

/** U0/N2 — personas (incl. the caller's own) never surface in the characters group. */
function personaExclusionPredicate(): RawBuilder<boolean> {
  return sql<boolean>`actors.actor_type != 'user'`;
}

/** U0/N3 — mirror of the list route's NSFW rating filter; own actors always pass. */
function actorNsfwPredicate(userId: string,): RawBuilder<boolean> {
  const ratings = sql.join(NSFW_RATINGS.map((rating,) => sql`${rating}`), sql`, `,);
  return sql<boolean>`(
    actors.content_rating IS NULL
    OR actors.content_rating NOT IN (${ratings})
    OR actors.owner_id = ${userId}
  )`;
}

/** Every U0 actor arm, in AND order; shared by the group query and value resolution. */
function actorAccessPredicates(access: ActorAccess,): RawBuilder<boolean>[] {
  const predicates = [actorVisibilityPredicate(access,), personaExclusionPredicate(),];
  if (!access.nsfwAllowed) { predicates.push(actorNsfwPredicate(access.userId,),); }
  return predicates;
}

/** OD-20/X-1 — the route log records the length and a hash of `q`, never the query. */
function redactQuery(q: string,): { qLength: number; qHash: string } {
  return { qLength: q.length, qHash: createHash("sha256",).update(q,).digest("hex",).slice(0, 16,), };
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

async function resolveChatOwners(
  database: Kysely<DB>,
  callerId: string,
  isAdmin: boolean,
  value: string,
): Promise<string[]> {
  if (value === "me") { return [callerId,]; }
  const rows = await database
    .selectFrom("chats",)
    .select("chats.created_by as ownerId",)
    .distinct()
    .where(visibleChatsPredicate(callerId, isAdmin,),)
    .where("chats.is_pinned", "!=", "archived",)
    .where(
      sql<boolean>`chats.created_by = ${value} OR chats.created_by IN (SELECT id FROM users WHERE username = ${value})`,
    )
    .execute();

  return rows.map((row,) => row.ownerId);
}

async function resolveActorOwners(
  database: Kysely<DB>,
  access: ActorAccess,
  value: string,
): Promise<string[]> {
  if (value === "me") { return [access.userId,]; }
  let query = database
    .selectFrom("actors",)
    .select("actors.owner_id as ownerId",)
    .distinct()
    .where(
      sql<boolean>`(actors.owner_id = ${value} OR actors.owner_id IN (SELECT id FROM users WHERE username = ${value}))`,
    );

  // Same U0 arms as the group query: an owner the caller cannot see resolves
  // exactly like a nonexistent one (no existence oracle).
  for (const predicate of actorAccessPredicates(access,)) { query = query.where(predicate,); }

  const rows = await query.execute();
  return rows
    .map((row,) => row.ownerId)
    .filter((id,): id is string => id !== null);
}

async function resolveChatParticipants(
  database: Kysely<DB>,
  callerId: string,
  isAdmin: boolean,
  value: string,
): Promise<string[]> {
  const rows = await database
    .selectFrom("actors",)
    .innerJoin("chat_participants", "chat_participants.actor_id", "actors.id",)
    .innerJoin("chats", "chats.id", "chat_participants.chat_id",)
    .leftJoin("users", "users.id", "actors.user_id",)
    .select("actors.id as actorId",)
    .distinct()
    .where("chats.is_pinned", "!=", "archived",)
    .where(visibleChatsPredicate(callerId, isAdmin,),)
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
  isAdmin: boolean,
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
      const ids = await resolveChatOwners(database, userId, isAdmin, value,);
      if (ids.length === 0) {
        notices.push({ code: "unresolved-value", field: clause.field, surface: "chats", },);
        predicates.push(sql<boolean>`1 = 0`,);
        continue;
      }

      predicates.push(negatePredicate(inIdPredicate("chats.created_by", ids,), clause.negated,),);
      continue;
    }

    if (clause.field === "participant") {
      const ids = await resolveChatParticipants(database, userId, isAdmin, value,);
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
  access: ActorAccess,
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
      const ids = await resolveActorOwners(database, access, value,);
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
          const chatAdmin = can(userRole, "admin.chat",);
          const characterAdmin = can(userRole, "admin.character",);
          // U0/N3: explicit NSFW ratings are gated like the actors list route;
          // an absent config fails closed instead of defaulting to allow.
          const nsfwAllowed = opts.config === undefined
            ? false
            : (await canAccessNsfw(database, opts.config, userId,)).allowed;

          const actorAccess: ActorAccess = { userId, isAdmin: characterAdmin, nsfwAllowed, };

          if (q === "") {
            return jsonResponse({ query: q, chats: [], messages: [], assets: [], characters: [], },);
          }

          const parsed = parseDsl(q,);
          if (parsed.mode === "plain") {
            const like = `%${escapeLike(q,)}%`;
            const plainActors = async () => {
              let actorsQuery = database
                .selectFrom("actors",)
                .select(["id as characterId", "display_name as name", "avatar_asset_id as avatarAssetId",],)
                .where(sql`display_name LIKE ${like} ESCAPE '\\'`.$castTo<boolean>(),);

              for (const predicate of actorAccessPredicates(actorAccess,)) {
                actorsQuery = actorsQuery.where(predicate,);
              }

              return actorsQuery.orderBy("display_name", "asc",).limit(limit,).execute();
            };

            const [chats, messages, assets, characters,] = await Promise.allSettled([
              database
                .selectFrom("chats",)
                .leftJoin("chat_participants", (join,) =>
                  join
                    .onRef("chat_participants.chat_id", "=", "chats.id",)
                    .on("chat_participants.actor_id", "=", userId,),)
                .leftJoin("actors", "actors.id", "chat_participants.actor_id",)
                .select([
                  "chats.id as chatId",
                  "chats.name as chatName",
                  "actors.display_name as characterName",
                  "actors.avatar_asset_id as characterAvatar",
                ],)
                .where(visibleChatsPredicate(userId, chatAdmin,),)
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
              plainActors(),
            ],);

            const chatRows = chats.status === "fulfilled" ? chats.value : [];
            const messageHits = messages.status === "fulfilled" ? messages.value : [];
            const assetHits = assets.status === "fulfilled" ? assets.value : [];
            const characterRows = characters.status === "fulfilled" ? characters.value : [];

            getLogger().child({ module: "omni-search", },).info("Omni search", {
              ...redactQuery(q,),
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
            const compiled = await compileChatClauses(database, parsed.clauses, userId, chatAdmin,);
            const predicates = [...compiled.predicates,];
            if (freeQuery.length > 0) {
              const like = `%${escapeLike(freeQuery,)}%`;
              predicates.push(
                sql<boolean>`(chats.name LIKE ${like} ESCAPE '\\' OR actors.display_name LIKE ${like} ESCAPE '\\')`,
              );
            }

            let chatsQuery = database
              .selectFrom("chats",)
              .leftJoin("chat_participants", (join,) =>
                join
                  .onRef("chat_participants.chat_id", "=", "chats.id",)
                  .on("chat_participants.actor_id", "=", userId,),)
              .leftJoin("actors", "actors.id", "chat_participants.actor_id",)
              .select([
                "chats.id as chatId",
                "chats.name as chatName",
                "actors.display_name as characterName",
                "actors.avatar_asset_id as characterAvatar",
              ],)
              .where(visibleChatsPredicate(userId, chatAdmin,),)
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
            const compiled = await compileCharacterClauses(database, parsed.clauses, actorAccess,);
            let actorsQuery = database
              .selectFrom("actors",)
              .select(["id as characterId", "display_name as name", "avatar_asset_id as avatarAssetId",],);

            for (const predicate of actorAccessPredicates(actorAccess,)) {
              actorsQuery = actorsQuery.where(
                predicate,
              );
            }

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
            // X-5: `chatId` is a messages-only axis; with `in:` excluding
            // messages it is ignored WITH a notice, never silently dropped.
            ...(query.chatId !== undefined && !allowedSurfaces.has("messages",)
              ? [{ code: "conflicting-scope" as const, field: "chatId", },]
              : []),
            ...chatTask.notices,
            ...messageTask.notices,
            ...assetTask.notices,
            ...characterTask.notices,
          ];

          getLogger().child({ module: "omni-search", },).info("Omni search", {
            ...redactQuery(q,),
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
function omniSuggestRoutes(opts: HandlerOpts, prefix = "/api",) {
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
