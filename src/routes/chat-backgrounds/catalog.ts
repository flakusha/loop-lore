// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat backgrounds — catalog sub-plugin (list/create/update background assets).
 */
import { Elysia, t, } from "elysia";
import { uid, } from "../../utils";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, requireUserId, } from "../http-utils";
import { BACKGROUND_TYPES, ChatBackgroundCreateBody, ChatBackgroundUpdateBody, } from "./shared";
import type { HandlerOpts, } from "./types";

const UPDATE_ALLOWED_KEYS = [
  "name",
  "type",
  "locationId",
  "worldId",
  "assetId",
  "config",
  "priority",
] as const;

/**
 * The 400 envelope for keys outside the update allowlist (settings.ts
 * convention: name the rejected keys and echo the allowlist).
 * @param rejectedKeys
 * @returns Response
 */
function updateKeysRejectedResponse(rejectedKeys: string[],): Response {
  return jsonResponse(
    {
      error: "Unknown background keys are not allowed",
      details: { rejectedKeys, allowedKeys: [...UPDATE_ALLOWED_KEYS,], },
    },
    400,
  );
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { backgrounds: { ...; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function catalogRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chat-backgrounds-catalog", },)
      .get(
        `${prefix}/backgrounds`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const backgrounds = await database.selectFrom("chat_backgrounds",).selectAll().orderBy("name", "asc",)
            .execute();

          return jsonResponse({ data: backgrounds, },);
        },
        {
          response: {
            200: t.Any(),
            401: ErrorResponse,
          },
          detail: {
            summary: "List chat backgrounds",
            description: "List all background assets in the catalog.",
            tags: ["Chats", "Backgrounds",],
          },
        },
      )
      .post(
        `${prefix}/backgrounds`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const body = ctx.body as {
            name: string;
            type?: string;
            locationId?: string | null;
            worldId?: string | null;
            assetId?: string | null;
            config?: string | null;
            priority?: number;
          };

          const name = (body.name ?? "").trim();
          if (!name) { return jsonResponse({ error: "name is required", }, 400,); }
          if (body.type && !BACKGROUND_TYPES.includes(body.type,)) {
            return jsonResponse({ error: `type must be one of: ${BACKGROUND_TYPES.join(", ",)}`, }, 400,);
          }

          const id = uid();
          await database
            .insertInto("chat_backgrounds",)
            .values({
              id,
              name,
              type: body.type ?? "static",
              location_id: body.locationId ?? null,
              world_id: body.worldId ?? null,
              asset_id: body.assetId ?? null,
              config: body.config ?? null,
              priority: body.priority ?? 0,
            },)
            .execute();

          return jsonResponse({ id, }, 201,);
        },
        {
          body: ChatBackgroundCreateBody,
          response: {
            201: t.Object({ id: t.String(), },),
            400: ErrorResponse,
            401: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Create chat background",
            description: "Create a background asset, optionally scoped to a location or world.",
            tags: ["Chats", "Backgrounds",],
          },
        },
      )
      .patch(
        `${prefix}/backgrounds/:id`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          // The body schema mirror strips unknown keys (additionalProperties:
          // false) before the handler, so `ctx.body` alone would silently
          // drop them. Re-check the untouched raw body stashed by the parse
          // hook below and reject keys outside the allowlist with 400
          // (settings.ts allowlist convention) before any DB write. An
          // unknown-only body hits this too; `{}` still falls through to the
          // "no fields to update" 400.
          const rawBody = (ctx as { rawBody?: unknown }).rawBody;
          const rejectedKeys = typeof rawBody === "object" && rawBody !== null
            ? Object.keys(rawBody,).filter(
              (key,) => !(UPDATE_ALLOWED_KEYS as readonly string[]).includes(key,),
            ).sort()
            : [];

          if (rejectedKeys.length > 0) { return updateKeysRejectedResponse(rejectedKeys,); }

          const body = ctx.body as {
            name?: string;
            type?: string;
            locationId?: string | null;
            worldId?: string | null;
            assetId?: string | null;
            config?: string | null;
            priority?: number;
          };

          if (body.name !== undefined && !body.name.trim()) {
            return jsonResponse({ error: "name is required", }, 400,);
          }

          if (body.type !== undefined && !BACKGROUND_TYPES.includes(body.type,)) {
            return jsonResponse({ error: `type must be one of: ${BACKGROUND_TYPES.join(", ",)}`, }, 400,);
          }

          const updates: {
            name?: string;
            type?: string;
            location_id?: string | null;
            world_id?: string | null;
            asset_id?: string | null;
            config?: string | null;
            priority?: number;
          } = {};

          if (body.name !== undefined) { updates.name = body.name.trim(); }
          if (body.type !== undefined) { updates.type = body.type; }
          if (body.locationId !== undefined) { updates.location_id = body.locationId; }
          if (body.worldId !== undefined) { updates.world_id = body.worldId; }
          if (body.assetId !== undefined) { updates.asset_id = body.assetId; }
          if (body.config !== undefined) { updates.config = body.config; }
          if (body.priority !== undefined) { updates.priority = body.priority; }
          if (Object.keys(updates,).length === 0) {
            return jsonResponse({ error: "no fields to update", }, 400,);
          }

          const row = await database
            .updateTable("chat_backgrounds",)
            .set(updates,)
            .where("id", "=", ctx.params.id,)
            .returningAll()
            .executeTakeFirst();

          if (!row) { return notFound("Background not found",); }

          return jsonResponse({ data: row, },);
        },
        {
          params: t.Object({ id: t.String(), },),
          body: ChatBackgroundUpdateBody,
          response: {
            200: t.Object({ data: t.Any(), },),
            400: ErrorResponse,
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Update chat background",
            description: "Update mutable fields of a background asset, including clearing its world or location scope.",
            tags: ["Chats", "Backgrounds",],
          },
          // Keep the raw request body: the framework strips unknown keys of
          // the body schema (dropping them), and the update allowlist has to
          // be checked against the untouched request (consent.ts precedent).
          parse: async (parseCtx,) => {
            const raw = await parseCtx.request.json().catch(() => undefined);
            Object.assign(parseCtx, { rawBody: raw, },);
            return raw;
          },
        },
      )
  );
}
