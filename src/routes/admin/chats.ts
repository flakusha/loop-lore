// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { sql, } from "kysely";
import { hardDeleteChat, } from "../../chat/service";
import { escapeLike, } from "../../search/query";
import {
  AdminChatUpdateBody,
  ChatIdParams,
  ErrorResponse,
  PaginationQuery,
  SuccessResponse,
} from "../../validation/schemas";
import {
  AdminChatDetail,
  AdminChatRow,
  AdminPaginatedEnvelope,
} from "../../validation/schemas/responses";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonNoContent,
  jsonResponse,
  parsePagination,
  withPermissionAuth,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { chats: { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function chatsRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-chats", },)
      // ── Chat management ────────────────────────────────────
      .get(
        `${prefix}/admin/chats`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const url = new URL(ctx.request.url,);
            const { page, pageSize, } = parsePagination(url.searchParams,);
            const offset = (page - 1) * pageSize;
            const q = url.searchParams.get("q",);
            const typeFilter = url.searchParams.get("type",);

            let countQuery = opts.database
              .selectFrom("chats",)
              .select(opts.database.fn.countAll<number>().as("total",),);

            let listQuery = opts.database
              .selectFrom("chats",)
              .select(["id", "name", "type", "created_by", "world_id", "is_pinned", "created_at", "updated_at",],)
              .orderBy("created_at", "desc",)
              .limit(pageSize,)
              .offset(offset,);

            if (q) {
              const like = `%${escapeLike(q,)}%`;
              countQuery = countQuery.where(sql<boolean>`name like ${like} escape '\\'`,);
              listQuery = listQuery.where(sql<boolean>`name like ${like} escape '\\'`,);
            }

            if (typeFilter) {
              countQuery = countQuery.where("type", "=", typeFilter as any,);
              listQuery = listQuery.where("type", "=", typeFilter as any,);
            }

            const countResult = await countQuery.executeTakeFirst();
            const total = countResult?.total ?? 0;
            const chats = await listQuery.execute();

            return jsonResponse({ data: chats, total, page, pageSize, },);
          },);
        },
        {
          query: PaginationQuery,
          response: {
            200: AdminPaginatedEnvelope(AdminChatRow,),
            401: ErrorResponse,
            403: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .get(
        `${prefix}/admin/chats/:id`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const { id, } = ctx.params as { id: string };
            const chat = await opts.database
              .selectFrom("chats",)
              .selectAll()
              .where("id", "=", id,)
              .executeTakeFirst();

            if (!chat) {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.chatNotFound",) ?? "Chat not found",
                status: HttpStatus.NotFound,
                code: ErrorCode.NotFound,
              },);
            }

            const msgCount = await opts.database
              .selectFrom("messages",)
              .select(opts.database.fn.countAll<number>().as("n",),)
              .where("chat_id", "=", id,)
              .executeTakeFirst();

            const participants = await opts.database
              .selectFrom("chat_participants",)
              .select(["actor_id", "role_in_chat", "joined_at",],)
              .where("chat_id", "=", id,)
              .execute();

            return jsonResponse({
              ...chat,
              messageCount: msgCount?.n ?? 0,
              participants,
            },);
          },);
        },
        {
          params: ChatIdParams,
          response: {
            200: AdminChatDetail,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .patch(
        `${prefix}/admin/chats/:id`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const { id, } = ctx.params as { id: string };
            const { is_pinned, world_id, } = ctx.body as { is_pinned?: string; world_id?: string | null };

            const VALID_PINNED_STATES: readonly string[] = ["pinned", "unpinned", "archived",];
            if (is_pinned !== undefined && !VALID_PINNED_STATES.includes(is_pinned,)) {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.invalidPinnedState",) ?? "Invalid is_pinned value",
                status: HttpStatus.BadRequest,
                code: ErrorCode.BadRequest,
              },);
            }

            const updates: Record<string, unknown> = {};
            if (is_pinned !== undefined) { updates.is_pinned = is_pinned; }
            if (world_id !== undefined) { updates.world_id = world_id; }
            if (Object.keys(updates,).length === 0) {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.noUpdatableFields",) ?? "No updatable fields",
                status: HttpStatus.BadRequest,
              },);
            }

            const result = await opts.database
              .updateTable("chats",)
              .set(updates as any,)
              .where("id", "=", id,)
              .executeTakeFirst();

            if (Number(result?.numUpdatedRows ?? 0,) === 0) {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.chatNotFound",) ?? "Chat not found",
                status: HttpStatus.NotFound,
                code: ErrorCode.NotFound,
              },);
            }

            return jsonResponse({ ok: true, },);
          },);
        },
        {
          body: AdminChatUpdateBody,
          params: ChatIdParams,
          response: {
            200: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .delete(
        `${prefix}/admin/chats/:id`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const { id, } = ctx.params as { id: string };

            // Existence pre-check: hardDeleteChat's settings guard
            // short-circuits for admin.chat, so an unknown id would
            // otherwise no-op to success instead of 404. Delegating to
            // hardDeleteChat keeps its chat.delete/admin.chat +
            // settings-access auth on top of this route's admin.system
            // gate, and its cascade removes FK-bound participants and
            // messages that a raw deleteFrom("chats") cannot.
            const existing = await opts.database
              .selectFrom("chats",)
              .select("id",)
              .where("id", "=", id,)
              .executeTakeFirst();

            if (!existing) {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.chatNotFound",) ?? "Chat not found",
                status: HttpStatus.NotFound,
                code: ErrorCode.NotFound,
              },);
            }

            const result = await hardDeleteChat(
              opts.database,
              id,
              requestAuth(ctx,).userId ?? "",
              requestAuth(ctx,).userRole,
            );

            if ("code" in result) {
              const status = result.code === "not_found"
                ? HttpStatus.NotFound
                : HttpStatus.Forbidden;

              return jsonError(result.message, status, result.code,);
            }

            return jsonNoContent();
          },);
        },
        {
          params: ChatIdParams,
          response: { 204: t.Void(), 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, },
        },
      )
  );
}
