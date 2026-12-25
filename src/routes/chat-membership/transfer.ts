// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { checkChatAccess, checkChatSettingsAccess, } from "../../chat/service";
import { recordLocationChange, } from "../../chat/service/location-events";
import { ensureSectionForLocation, } from "../../chat/service/section-transition";
import { ErrorResponse, } from "../../validation/schemas";
import { autoSyncChatBackground, } from "../chat-backgrounds";
import { forbiddenResponse as forbidden, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { transfer: { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function transferRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chat-membership-transfer", },)
      // ── Transfer chat to new location ────────────────────────
      .post(
        `${prefix}/chats/:id/transfer`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = requestAuth(ctx,).userRole;

          const chatId = (ctx.params as { id: string }).id;
          const body = ctx.body as { locationId: string };
          if (!body?.locationId) {
            return jsonError({ message: "locationId required", status: 400, },);
          }

          // Check access
          const access = await checkChatAccess(database, chatId, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          // Write-tier authority: a location transfer mutates chat-level
          // state, so the read-tier guard above (which admits any reader of
          // a public chat) is not sufficient — mirror
          // `routes/chats/moderation.ts`.
          const settingsAccess = await checkChatSettingsAccess(database, chatId, userId, userRole,);
          if (!settingsAccess.ok) { return forbidden(); }

          // Get chat to check world_id and capture the previous location
          const chat = await database
            .selectFrom("chats",)
            .select(["world_id", "current_location_id",],)
            .where("id", "=", chatId,)
            .executeTakeFirst();

          if (!chat) {
            return jsonError({ message: "Chat not found", status: 404, },);
          }

          // Verify location exists and belongs to same world
          const location = await database
            .selectFrom("locations",)
            .select(["id", "world_id", "name",],)
            .where("id", "=", body.locationId,)
            .executeTakeFirst();

          if (!location) {
            return jsonError({ message: "Location not found", status: 404, },);
          }

          if (location.world_id !== chat.world_id) {
            return jsonError({ message: "Location not in chat's world", status: 400, },);
          }

          await database.transaction().execute(async (tx,) => {
            await tx
              .updateTable("chats",)
              .set({
                current_location_id: body.locationId,
                updated_at: new Date().toISOString(),
              },)
              .where("id", "=", chatId,)
              .execute();

            await recordLocationChange(tx, {
              chatId,
              fromLocationId: chat.current_location_id,
              toLocationId: body.locationId,
              source: "manual",
            },);

            // Multi-location spanning: the destination gets a journey section
            // (no-op when the latest section already covers it).
            await ensureSectionForLocation(tx, {
              chatId,
              locationId: body.locationId,
              label: location.name,
            },);

            await autoSyncChatBackground(tx, chatId, body.locationId,);
          },);

          log().info("Chat transferred", { chatId, locationId: body.locationId, },);

          return jsonResponse({ ok: true, locationId: body.locationId, location_name: location.name, },);
        },
        {
          params: t.Object({ id: t.String({ format: "uuid", },), },),
          body: t.Object({ locationId: t.String({ format: "uuid", },), },),
          response: {
            200: t.Object({
              ok: t.Boolean(),
              locationId: t.String(),
              location_name: t.String(),
            },),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
  );
}
