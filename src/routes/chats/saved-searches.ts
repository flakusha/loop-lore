// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-user saved chat searches (TASK-saved-searches-per-user-chat-flag).
 *
 * A saved search stores the chat-list query plus the filter snapshot, and
 * optionally the chat it belongs to (`chatId` null = it applies in every
 * chat). Every row is private to its `user_id`: list/update/delete are scoped
 * by the session user, never by a body or param id alone.
 */
import { Elysia, t, } from "elysia";
import type { Selectable, } from "kysely";
import { checkChatAccess, } from "../../chat/service";
import type { DB, } from "../../db/schema";
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import { ChatListFiltersBody, ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, notFoundResponse, requireUserId, } from "../http-utils";
import type { HandlerOpts, } from "./types";

type SavedSearchRow = Selectable<DB["saved_searches"]>;

/** Session identity the auth middleware derives onto the Elysia context. */
interface AuthContext {
  userId: string | null;
  userRole: string | null;
}

/** Public shape of a saved search (snake_case row → camelCase API). */
interface SavedSearch {
  id: string;
  name: string;
  query: string;
  chatId: string | null;
  filters: unknown;
  createdAt: string;
  updatedAt: string;
}

const SavedSearchParams = t.Object({ id: t.String({ minLength: 1, maxLength: 64, },), },);
const SavedSearchListQuery = t.Object({
  /** When set, chat-scoped searches are narrowed to this chat (global ones stay). */
  chatId: t.Optional(t.String({ minLength: 1, maxLength: 64, },),),
},);

const SavedSearchBody = t.Object(
  {
    name: t.String({ minLength: 1, maxLength: 100, },),
    query: t.String({ maxLength: 500, },),
    /** null/omitted = global saved search; a chat id scopes it to that chat. */
    chatId: t.Optional(t.Union([t.String({ minLength: 1, maxLength: 64, },), t.Null(),],),),
    /** Chat-list filter snapshot; omitted/null = query-only saved search. */
    filters: t.Optional(t.Union([ChatListFiltersBody, t.Null(),],),),
  },
  { additionalProperties: false, },
);

const SavedSearchResponse = t.Object({
  data: t.Object({
    id: t.String(),
    name: t.String(),
    query: t.String(),
    chatId: t.Nullable(t.String(),),
    filters: t.Any(),
    createdAt: t.String(),
    updatedAt: t.String(),
  },),
},);

/** Stored filter JSON as a value; anything that no longer parses degrades to null. */
function storedFilters(raw: string | null,): unknown {
  if (raw === null) { return null; }
  const parsed = safeJsonParse(raw,);
  return parsed.ok ? parsed.value : null;
}

/** Filter snapshot as stored JSON; unset or unserializable snapshots store null. */
function serializeFilters(filters: unknown,): string | null {
  if (!filters) { return null; }
  const serialized = safeJsonStringify(filters,);
  return serialized.ok ? serialized.value : null;
}

/**
 * @param row persisted saved-search row
 * @returns the row as the public camelCase shape
 */
function toSavedSearch(row: SavedSearchRow,): SavedSearch {
  return {
    id: row.id,
    name: row.name,
    query: row.query,
    chatId: row.chat_id,
    filters: storedFilters(row.filters,),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param opts
 * @param prefix
 * @returns the saved-search CRUD plugin (`/chats/saved-searches`)
 */
export function savedSearchRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chats-saved-searches", },)
      // List the caller's searches; `chatId` keeps globals + that chat's.
      .get(
        `${prefix}/chats/saved-searches`,
        async (ctx,) => {
          const auth = ctx as typeof ctx & AuthContext;
          const userId = requireUserId(auth,);
          if (typeof userId !== "string") { return userId; }

          const chatId = ctx.query.chatId;
          let listQuery = database
            .selectFrom("saved_searches",)
            .selectAll()
            .where("user_id", "=", userId,);

          if (chatId !== undefined) {
            listQuery = listQuery.where((eb,) => eb.or([eb("chat_id", "is", null,), eb("chat_id", "=", chatId,),],));
          }

          const rows = await listQuery.orderBy("name", "asc",).orderBy("id", "asc",).execute();
          return jsonResponse({ data: rows.map(toSavedSearch,), },);
        },
        {
          query: SavedSearchListQuery,
          response: {
            200: t.Any(),
            401: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "List the caller's saved chat searches",
            tags: ["Chats",],
          },
        },
      )
      // Create one, optionally scoped to a chat the caller can access.
      .post(
        `${prefix}/chats/saved-searches`,
        async (ctx,) => {
          const auth = ctx as typeof ctx & AuthContext;
          const userId = requireUserId(auth,);
          if (typeof userId !== "string") { return userId; }

          const body = ctx.body;
          const chatId = body.chatId ?? null;
          if (chatId !== null) {
            const access = await checkChatAccess(database, chatId, userId, auth.userRole,);
            if (!access.ok) { return notFoundResponse("Chat not found",); }
          }

          const id = crypto.randomUUID();
          const now = new Date().toISOString();
          await database
            .insertInto("saved_searches",)
            .values({
              id,
              user_id: userId,
              chat_id: chatId,
              name: body.name,
              query: body.query,
              filters: serializeFilters(body.filters,),
              created_at: now,
              updated_at: now,
            },)
            .execute();

          const row = await database
            .selectFrom("saved_searches",)
            .selectAll()
            .where("id", "=", id,)
            .executeTakeFirstOrThrow();

          return jsonResponse({ data: toSavedSearch(row,), },);
        },
        {
          body: SavedSearchBody,
          response: {
            200: SavedSearchResponse,
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Save a chat search",
            tags: ["Chats",],
          },
        },
      )
      // Replace one of the caller's searches (ownership is in the WHERE).
      .put(
        `${prefix}/chats/saved-searches/:id`,
        async (ctx,) => {
          const auth = ctx as typeof ctx & AuthContext;
          const userId = requireUserId(auth,);
          if (typeof userId !== "string") { return userId; }

          const { id, } = ctx.params;
          const existing = await database
            .selectFrom("saved_searches",)
            .select("id",)
            .where("id", "=", id,)
            .where("user_id", "=", userId,)
            .executeTakeFirst();

          if (!existing) { return notFoundResponse("Saved search not found",); }

          const body = ctx.body;
          const chatId = body.chatId ?? null;
          if (chatId !== null) {
            const access = await checkChatAccess(database, chatId, userId, auth.userRole,);
            if (!access.ok) { return notFoundResponse("Chat not found",); }
          }

          await database
            .updateTable("saved_searches",)
            .set({
              name: body.name,
              query: body.query,
              chat_id: chatId,
              filters: serializeFilters(body.filters,),
              updated_at: new Date().toISOString(),
            },)
            .where("id", "=", id,)
            .where("user_id", "=", userId,)
            .execute();

          const row = await database
            .selectFrom("saved_searches",)
            .selectAll()
            .where("id", "=", id,)
            .where("user_id", "=", userId,)
            .executeTakeFirst();

          if (!row) { return notFoundResponse("Saved search not found",); }

          return jsonResponse({ data: toSavedSearch(row,), },);
        },
        {
          params: SavedSearchParams,
          body: SavedSearchBody,
          response: {
            200: SavedSearchResponse,
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Replace one of the caller's saved chat searches",
            tags: ["Chats",],
          },
        },
      )
      // Delete one of the caller's searches.
      .delete(
        `${prefix}/chats/saved-searches/:id`,
        async (ctx,) => {
          const auth = ctx as typeof ctx & AuthContext;
          const userId = requireUserId(auth,);
          if (typeof userId !== "string") { return userId; }

          const result = await database
            .deleteFrom("saved_searches",)
            .where("id", "=", ctx.params.id,)
            .where("user_id", "=", userId,)
            .executeTakeFirst();

          if (result.numDeletedRows === 0n) { return notFoundResponse("Saved search not found",); }

          return jsonResponse({ ok: true, },);
        },
        {
          params: SavedSearchParams,
          response: {
            200: t.Object({ ok: t.Boolean(), },),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Delete one of the caller's saved chat searches",
            tags: ["Chats",],
          },
        },
      )
  );
}
