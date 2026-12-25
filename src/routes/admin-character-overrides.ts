// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin Character Overrides Routes
 *
 * API endpoints for admin-level character management:
 * visibility overrides, license overrides, bans, approvals, restrictions.
 * Requires admin role.
 */
import { Elysia, t, } from "elysia";
import type { AdminOverrideAction, } from "../db/enums-character/avatar";
import type { LicenseType, VisibilityOverride, } from "../db/enums-character/content";
import { can, } from "../users/permissions";
import { AdminOverrideCreateBody, ErrorResponse, Id, SuccessResponse, } from "../validation/schemas";
import { HttpStatus, jsonCreated, jsonError, jsonResponse, requireUserId, } from "./http-utils";
import type { HandlerOpts, } from "./http-utils/handler-context";
import { requestAuth, } from "./http-utils/handler-context";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { "character-overrides": { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function adminCharacterOverridesRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "admin-character-overrides", },)
    // ── List all overrides (admin only) ──────────────────────
    .get(`${prefix}/admin/character-overrides`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const userRole = requestAuth(ctx,).userRole as string | null;
      if (!can(userRole, "admin.settings",)) {
        return jsonError({
          message: requestAuth(ctx,).t?.("errors.forbidden",) ?? "Forbidden",
          status: HttpStatus.Forbidden,
        },);
      }

      const overrides = await database
        .selectFrom("admin_character_overrides",)
        .selectAll()
        .execute();

      return jsonResponse(overrides,);
    }, {
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
      },
      detail: {
        summary: "List all character overrides",
        description: "Returns all admin character overrides across all actors. Requires admin role.",
        tags: ["Admin", "Characters",],
      },
    },)
    // ── List overrides for a specific actor ────────────────────
    .get(`${prefix}/admin/actors/:actorId/overrides`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const userRole = requestAuth(ctx,).userRole as string | null;
      if (!can(userRole, "admin.settings",)) {
        return jsonError({
          message: requestAuth(ctx,).t?.("errors.forbidden",) ?? "Forbidden",
          status: HttpStatus.Forbidden,
        },);
      }

      const { actorId, } = ctx.params as { actorId: string };

      const overrides = await database
        .selectFrom("admin_character_overrides",)
        .selectAll()
        .where("actor_id", "=", actorId,)
        .execute();

      return jsonResponse(overrides,);
    }, {
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
      },
      detail: {
        summary: "List overrides for a specific actor",
        description: "Returns all character overrides for a specific actor. Requires admin role.",
        tags: ["Admin", "Characters",],
      },
    },)
    // ── Create a new override ──────────────────────────────────
    .post(`${prefix}/admin/actors/:actorId/overrides`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const userRole = requestAuth(ctx,).userRole as string | null;
      if (!can(userRole, "admin.settings",)) {
        return jsonError({
          message: requestAuth(ctx,).t?.("errors.forbidden",) ?? "Forbidden",
          status: HttpStatus.Forbidden,
        },);
      }

      const { actorId, } = ctx.params;
      const { action, visibility_override, license_override, reason, expires_at, } = ctx.body;

      const id = crypto.randomUUID();
      await database
        .insertInto("admin_character_overrides",)
        .values({
          id,
          actor_id: actorId,
          admin_id: userId,
          action: action as AdminOverrideAction,
          visibility_override: (visibility_override ?? null) as VisibilityOverride | null,
          license_override: (license_override ?? null) as LicenseType | null,
          reason: reason ?? null,
          expires_at: expires_at ?? null,
          created_at: new Date().toISOString(),
        },)
        .execute();

      return jsonCreated({ id, },);
    }, {
      params: t.Object({ actorId: Id, },),
      body: AdminOverrideCreateBody,
      response: {
        201: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Create a character override",
        description:
          "Creates a new admin override for a specific actor with action, visibility, license, reason, and expiration.",
        tags: ["Admin", "Characters",],
      },
    },)
    // ── Delete an override ─────────────────────────────────────
    .delete(`${prefix}/admin/character-overrides/:overrideId`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const userRole = requestAuth(ctx,).userRole as string | null;
      if (!can(userRole, "admin.settings",)) {
        return jsonError({
          message: requestAuth(ctx,).t?.("errors.forbidden",) ?? "Forbidden",
          status: HttpStatus.Forbidden,
        },);
      }

      const { overrideId, } = ctx.params as { overrideId: string };

      await database
        .deleteFrom("admin_character_overrides",)
        .where("id", "=", overrideId,)
        .execute();

      return jsonResponse({ ok: true, },);
    }, {
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
      },
      detail: {
        summary: "Delete a character override",
        description: "Removes an admin character override by ID. Requires admin role.",
        tags: ["Admin", "Characters",],
      },
    },);
}
