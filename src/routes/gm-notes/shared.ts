// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM Notes — shared CRUD core for shadow notes and whitenotes.
 *
 * Both surfaces expose the same chat-scoped list/create/delete shape over
 * different tables, ordering, row construction and body schemas, so the
 * handler boilerplate lives here once and each surface file supplies its
 * configuration (see `./shadow`, `./whitenotes`).
 */
import type { TSchema, } from "@sinclair/typebox";
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { checkChatSettingsAccess, } from "../../chat/service";
import type { DB, } from "../../db/schema";
import { uid, } from "../../utils";
import {
  ChatIdParams,
  ErrorResponse,
  PaginationQuery,
  SuccessResponse,
} from "../../validation/schemas";
import {
  forbiddenResponse as forbidden,
  jsonCreated,
  jsonNoContent,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { NoteIdParams, } from "./schemas";
import type { HandlerOpts, } from "./types";

/** Arguments handed to a surface's row builder. */
export interface GmNoteBuildArgs<Body,> {
  database: Kysely<DB>;
  body: Body;
  chatId: string;
  noteId: string;
  now: string;
}

/** Per-surface configuration for {@link gmNoteRoutes}. */
export interface GmNoteConfig<Body,> {
  /** Elysia plugin name. */
  pluginName: string;
  /** URL segment under `/chats/:id/`. */
  segment: string;
  /** Backing table. */
  table: "shadow_notes" | "whitenotes";
  /** Request body schema for the create endpoint. */
  bodySchema: TSchema;
  /** 404 message for a missing note on delete. */
  notFoundMessage: string;
  /** List ordering columns, each applied descending. */
  orderColumns: readonly string[];
  /**
   * Build the insert row for a create request, or return a `Response`
   * to short-circuit (validation failures keep their verbatim bodies).
   */
  buildRow: (args: GmNoteBuildArgs<Body>,) => Promise<Record<string, unknown> | Response>;
  /** Optional per-row projection for list results. */
  decorateRow?: (row: Record<string, unknown>,) => Record<string, unknown>;
}

/**
 * Chat-scoped list/create/delete routes shared by shadow notes and
 * whitenotes; per-surface differences arrive via `config`.
 * @param args - route options, route prefix and per-surface configuration
 * @returns the mounted plugin
 */
export function gmNoteRoutes<Body,>(
  { config, opts, prefix, }: { config: GmNoteConfig<Body>; opts: HandlerOpts; prefix: string },
) {
  const { database, } = opts;
  const base = `${prefix}/chats/:id/${config.segment}`;

  return (
    new Elysia({ name: config.pluginName, },)
      .get(
        base,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = requestAuth(ctx,).userRole;
          const id = (ctx.params as { id: string }).id;

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          const page = Math.max(1, Math.floor((ctx.query.page as number) ?? 1,),);
          const pageSize = Math.min(Math.max(1, Math.floor((ctx.query.pageSize as number) ?? 50,),), 200,);
          const offset = (page - 1) * pageSize;

          // NOTE: selectAll() is REQUIRED — Kysely 0.29 emits an empty
          // select list (`select from ...`) when `.select()` is omitted,
          // which SQLite rejects with "near 'from': syntax error".
          // Queries also run sequentially (not Promise.all) — bun:sqlite
          // is single-connection and interleaving is safer to avoid.
          let query = database.selectFrom(config.table,).selectAll().where("chat_id", "=", id,);
          for (const column of config.orderColumns) {
            query = query.orderBy(column as never, "desc",);
          }

          const rows = await query.limit(pageSize,).offset(offset,).execute();

          const items = config.decorateRow
            ? rows.map((row,) => config.decorateRow!(row as Record<string, unknown>,))
            : rows;

          const countResult = await database
            .selectFrom(config.table,)
            .select(database.fn.countAll<number>().as("total",),)
            .where("chat_id", "=", id,)
            .executeTakeFirst();

          const total = countResult?.total ?? 0;
          return jsonResponse({ items, total, page, pageSize, },);
        },
        {
          params: ChatIdParams,
          query: PaginationQuery,
          response: {
            200: SuccessResponse,
            401: ErrorResponse,
            403: ErrorResponse,
          },
        },
      )
      .post(
        base,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = requestAuth(ctx,).userRole;
          const id = (ctx.params as { id: string }).id;

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          const body = ctx.body as Body;
          const noteId = uid();
          const now = new Date().toISOString();

          const row = await config.buildRow({ database, body, chatId: id, noteId, now, },);
          if (row instanceof Response) { return row; }

          await database.insertInto(config.table,).values(row as never,).execute();

          return jsonCreated({ id: noteId, },);
        },
        {
          params: ChatIdParams,
          body: config.bodySchema,
          response: {
            201: SuccessResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
          },
        },
      )
      .delete(
        `${base}/:noteId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = requestAuth(ctx,).userRole;
          const { id, noteId, } = ctx.params as { id: string; noteId: string };

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          const result = await database
            .deleteFrom(config.table,)
            .where("id", "=", noteId,)
            .where("chat_id", "=", id,)
            .executeTakeFirst();

          if (Number(result?.numDeletedRows ?? 0,) === 0) {
            return notFound(config.notFoundMessage,);
          }

          return jsonNoContent();
        },
        {
          params: NoteIdParams,
          response: {
            204: t.Void(),
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
          },
        },
      )
  );
}
