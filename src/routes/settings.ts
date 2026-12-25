// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Settings Routes
 *
 * Per-user settings CRUD:
 *   GET  /api/settings           — get current user settings
 *   PATCH /api/settings          — update current user settings
 *   GET  /api/settings/export    — bulk export user data (ZIP)
 *
 * Elysia plugin — uses auth guard for authentication (context.userId available).
 */

import { isComfyUIModelName, } from "@loop-lore/core/config/schema/providers";
import { Elysia, t, } from "elysia";
import JSZip from "jszip";
import type { Kysely, } from "kysely";
import { ActorType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createRateLimiter, } from "../middleware/rate-limit";
import { jsonParseOr, safeJsonStringify, } from "../utils";
import { ErrorResponse, settingsBodyRejection, } from "../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "./http-utils";

const exportLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 10, },);

/**
 * Role-compatibility rule for ComfyUI model pins: the registry schema already
 * enforces the record and field shapes, so this adds only the role-name check
 * it cannot express.
 * @param value - comfyUiModels map that passed the registry schema
 */
function hasIncompatibleComfyUIModelNames(value: Record<string, unknown>,): boolean {
  return Object.values(value,).some((selection,) => {
    const entry = selection as Record<string, unknown>;
    if (entry.noVae === true && entry.vae !== undefined) { return true; }
    return (["clip", "diffusion", "vae",] as const).some((role,) => {
      const name = entry[role];
      return typeof name === "string" && !isComfyUIModelName(role, name,);
    },);
  },);
}

/**
 * @param database
 * @param userId
 */
async function handleGetSettings(database: Kysely<DB>, userId: string,): Promise<Response> {
  const user = await database
    .selectFrom("users",)
    .select("settings",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  const settings = user?.settings ? jsonParseOr(user.settings, {},) : {};
  return jsonResponse(settings,);
}

/**
 * @param database
 * @param userId
 * @param body
 */
async function handleUpdateSettings(
  database: Kysely<DB>,
  userId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  // Closed allowlist plus registry-derived value shape (BUG-patch-settings-
  // endpoint-has-no-key-allowlist): unknown keys are surfaced as 400 with the
  // rejected list instead of being merged, and known keys must satisfy the
  // registry contract.
  const rejection = settingsBodyRejection(body,);
  if (rejection) { return rejection; }

  // ComfyUI model pins are a trust-boundary value: the registry schema checks
  // their shape, this rejects names that cannot exist in a role.
  if (
    "comfyUiModels" in body &&
    hasIncompatibleComfyUIModelNames(body.comfyUiModels as Record<string, unknown>,)
  ) {
    return jsonError(
      "comfyUiModels must map provider names to compatible model selections",
      HttpStatus.BadRequest,
      "validation_error" as never,
    );
  }

  const current = await database
    .selectFrom("users",)
    .select("settings",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  const currentSettings = current?.settings ? jsonParseOr(current.settings, {},) : {};
  const merged = { ...currentSettings, ...body, };

  const mergedResult = safeJsonStringify(merged,);
  if (!mergedResult.ok) {
    return jsonError({ message: "Invalid settings data", status: HttpStatus.BadRequest, },);
  }

  await database
    .updateTable("users",)
    .set({ settings: mergedResult.value, },)
    .where("id", "=", userId,)
    .execute();

  return jsonResponse(merged,);
}

/**
 * @param database
 * @param userId
 */
async function handleExportAll(database: Kysely<DB>, userId: string,): Promise<Response> {
  const user = await database
    .selectFrom("users",)
    .select("settings",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  const settings = user?.settings ? jsonParseOr(user.settings, {},) : {};

  const characters = await database
    .selectFrom("actors",)
    .selectAll()
    .where("owner_id", "=", userId,)
    .where("actor_type", "=", ActorType.Character,)
    .execute();

  const chats = await database.selectFrom("chats",).selectAll().where("created_by", "=", userId,).execute();

  const assets = await database
    .selectFrom("assets",)
    .select(["id", "filename", "mime_type", "asset_type", "size_bytes", "created_at",],)
    .where("owner_id", "=", userId,)
    .execute();

  const zip = new JSZip();
  const settingsStr = safeJsonStringify(settings,);
  const charactersStr = safeJsonStringify(characters,);
  const chatsStr = safeJsonStringify(chats,);
  const assetsStr = safeJsonStringify(assets,);
  zip.file("settings.json", settingsStr.ok ? settingsStr.value : "{}",);
  zip.file("characters.json", charactersStr.ok ? charactersStr.value : "[]",);
  zip.file("chats.json", chatsStr.ok ? chatsStr.value : "[]",);
  zip.file("assets.json", assetsStr.ok ? assetsStr.value : "[]",);

  const buffer = await zip.generateAsync({ type: "arraybuffer", },);
  return new Response(buffer, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="loop-lore-export.zip"',
    },
  },);
}

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { settings: { get: { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function settingsRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "settings", },)
    .get(
      `${prefix}/settings`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        return handleGetSettings(database, userId,);
      },
      {
        response: {
          200: t.Any(),
          401: ErrorResponse,
        },
        detail: {
          summary: "Get settings",
          description: "Get the authenticated user's settings (models, generation, UI preferences).",
          tags: ["Settings",],
        },
      },
    )
    .patch(
      `${prefix}/settings`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const body = ctx.body;
        return handleUpdateSettings(database, userId, body,);
      },
      {
        // Free-form record at the body level so the handler can see every
        // key the client sent. The schema enforces per-key shape and the
        // type of known values; TypeBox's `additionalProperties: false`
        // would strip unknown keys before the handler runs, which would
        // silently swallow a `isAdmin` injection attempt. The route-layer
        // check rejects unknown keys with 400 instead.
        body: t.Record(t.String(), t.Unknown(),),
        response: {
          200: t.Any(),
          400: ErrorResponse,
          401: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Update settings",
          description: "Merge partial settings into the authenticated user's existing settings.",
          tags: ["Settings",],
        },
      },
    )
    .get(
      `${prefix}/settings/export`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const result = exportLimiter.consume(userId,);
        if (!result.allowed) {
          return jsonError({ message: "Rate limit exceeded", status: 429, },);
        }

        return handleExportAll(database, userId,);
      },
      {
        response: {
          200: t.Any(),
          401: ErrorResponse,
          429: ErrorResponse,
        },
        detail: {
          summary: "Export settings",
          description: "Export all user settings as a downloadable JSON file.",
          tags: ["Settings",],
        },
      },
    );
}
