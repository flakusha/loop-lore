// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { batchArchiveChats, batchDeleteChats, batchExportChats, } from "../../chat/service";
import { safeJsonStringify, } from "../../utils";
import { BatchIdsBody, ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, notFoundResponse as notFound, requireUserId, } from "../http-utils";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { batch: { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function batchRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chats-batch", },)
      // ── Batch chat operations ──────────────────────────────────
      .post(
        `${prefix}/chats/batch/archive`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const ids = (ctx.body as { ids: string[] }).ids;
          const archived = await batchArchiveChats(database, ids, userId,);
          if (archived.length === 0) { return notFound("No chats found",); }
          return jsonResponse({ ok: true, archived: archived.length, },);
        },
        {
          body: BatchIdsBody,
          response: {
            200: t.Object({ ok: t.Boolean(), archived: t.Number(), },),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .post(
        `${prefix}/chats/batch/delete`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const ids = (ctx.body as { ids: string[] }).ids;
          const deleted = await batchDeleteChats(database, ids, userId,);
          if (deleted === 0) { return notFound("No chats found",); }
          return jsonResponse({ ok: true, deleted, },);
        },
        {
          body: BatchIdsBody,
          response: {
            200: t.Object({ ok: t.Boolean(), deleted: t.Number(), },),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .post(
        `${prefix}/chats/batch/export`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const ids = (ctx.body as { ids: string[] }).ids;
          const exportData = await batchExportChats(database, ids, userId,);
          if (!exportData) { return notFound("No chats found",); }
          const json = safeJsonStringify(exportData,);
          return new Response(json.ok ? json.value : "[]", {
            headers: {
              "Content-Type": "application/json",
              "Content-Disposition": 'attachment; filename="chats-export.json"',
            },
          },);
        },
        {
          body: BatchIdsBody,
          response: { 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, },
        },
      )
  );
}
