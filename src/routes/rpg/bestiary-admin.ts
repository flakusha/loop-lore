// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bestiary CRUD + admin force spawn/cull routes.
 *
 *   PUT  /api/rpg/bestiary/worlds/:worldId/monsters/:templateId
 *   DELETE /api/rpg/bestiary/worlds/:worldId/monsters/:templateId
 *   POST /api/admin/bestiary/:speciesId/force-spawn
 *   POST /api/admin/bestiary/:speciesId/force-cull
 *
 * CRUD routes are world-owner gated; force operations require `admin.system`
 * and converge `monster_spawns` to `targetCount` idempotently, auditing the
 * change in `log_entries`. Uses the shipped `monster_templates` /
 * `monster_spawns` tables — no `LocationPopulation` table exists.
 */
import { Elysia, t, } from "elysia";
import {
  convergeSpawns,
  deleteMonsterTemplate,
  type MonsterTemplatePatch,
  updateMonsterTemplate,
} from "../../rpg/bestiary-admin";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import {
  badRequestResponse,
  internalError,
  jsonResponse,
  notFoundResponse,
  requirePermissionUserId,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireWorldOwner, } from "../worlds/access";
import { templateBody, } from "./bestiary-schemas";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

const updateTemplateBody = t.Partial(
  t.Object({ ...templateBody.properties, worldId: t.Never(), },),
);

const templateParams = t.Object({ worldId: t.String(), templateId: t.String(), },);
const forceBody = t.Object({
  locationId: t.String(),
  targetCount: t.Integer({ minimum: 0, maximum: 100, },),
  reason: t.String({ minLength: 1, maxLength: 500, pattern: "\\S", },),
},);

const forceParams = t.Object({ speciesId: t.String(), },);
const errorResponses = {
  200: SuccessResponse,
  400: ErrorResponse,
  401: ErrorResponse,
  403: ErrorResponse,
  404: ErrorResponse,
  422: ErrorResponse,
};

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns the bestiary CRUD + admin plugin
 */
export function bestiaryAdminRoutes({ database, }: HandlerOpts, prefix = "/api",): Elysia {
  const R = `${prefix}/rpg/bestiary`;

  /**
   * @param ctx
   * @param action
   */
  async function force(ctx: {
    params: { speciesId: string };
    body: { locationId: string; targetCount: number; reason: string };
    userId?: string | null;
    userRole?: string | null;
    t?: (key: string,) => string;
  }, action: "bestiary.force_spawn" | "bestiary.force_cull",) {
    const adminId = requirePermissionUserId(ctx, "admin.system",);
    if (typeof adminId !== "string") { return adminId; }

    const location = await database.selectFrom("locations",).select("world_id",)
      .where("id", "=", ctx.body.locationId,).executeTakeFirst();

    if (!location) { return notFoundResponse("Location",); }

    try {
      const result = await convergeSpawns({
        db: database,
        worldId: location.world_id,
        locationId: ctx.body.locationId,
        templateId: ctx.params.speciesId,
        targetCount: ctx.body.targetCount,
        now: new Date(),
        userId: adminId,
        reason: ctx.body.reason.trim(),
        action,
      },);

      if (!result) { return notFoundResponse("Monster template",); }
      return jsonResponse(result,);
    } catch (error) {
      return internalError(log(), "Failed to converge monster spawns", error,);
    }
  }

  return new Elysia({ name: "rpg-bestiary-admin", },)
    // ── Update a template ─────────────────────────────────
    .put(`${R}/worlds/:worldId/monsters/:templateId`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const denied = await requireWorldOwner(database, ctx.params.worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }

      try {
        const updated = await updateMonsterTemplate({
          db: database,
          worldId: ctx.params.worldId,
          templateId: ctx.params.templateId,
          patch: ctx.body as MonsterTemplatePatch,
          now: new Date(),
        },);

        if (!updated) { return notFoundResponse("Monster template",); }
        return jsonResponse(updated,);
      } catch (error) {
        if (error instanceof Error && error.message.includes("name must not be blank",)) {
          return badRequestResponse(error.message,);
        }

        return internalError(log(), "Failed to update monster template", error,);
      }
    }, {
      params: templateParams,
      body: updateTemplateBody,
      response: errorResponses,
      detail: {
        summary: "Update a monster template",
        description: "Update editable fields of a world-owned monster template; global templates cannot be retargeted.",
        tags: ["RPG", "Bestiary",],
      },
    },)
    // ── Delete a template ─────────────────────────────────
    .delete(`${R}/worlds/:worldId/monsters/:templateId`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const denied = await requireWorldOwner(database, ctx.params.worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }
      try {
        const deleted = await deleteMonsterTemplate({
          db: database,
          worldId: ctx.params.worldId,
          templateId: ctx.params.templateId,
        },);

        if (!deleted) { return notFoundResponse("Monster template",); }
        return jsonResponse({ deleted: true, },);
      } catch (error) {
        return internalError(log(), "Failed to delete monster template", error,);
      }
    }, {
      params: templateParams,
      response: errorResponses,
      detail: {
        summary: "Delete a monster template",
        description: "Delete a world-owned monster template; cascades its placed spawns.",
        tags: ["RPG", "Bestiary",],
      },
    },)
    // ── Admin force spawn ─────────────────────────────────
    .post(`${prefix}/admin/bestiary/:speciesId/force-spawn`, (ctx,) => force(ctx, "bestiary.force_spawn",), {
      params: forceParams,
      body: forceBody,
      response: errorResponses,
      detail: {
        summary: "Force monster spawns to target count",
        description: "Admin-only idempotent convergence of a species' spawns at a location, with an audit entry.",
        tags: ["RPG", "Bestiary", "Admin",],
      },
    },)
    // ── Admin force cull ──────────────────────────────────
    .post(`${prefix}/admin/bestiary/:speciesId/force-cull`, (ctx,) => force(ctx, "bestiary.force_cull",), {
      params: forceParams,
      body: forceBody,
      response: errorResponses,
      detail: {
        summary: "Force-cull monster spawns to target count",
        description: "Admin-only idempotent reduction of a species' spawns at a location, with an audit entry.",
        tags: ["RPG", "Bestiary", "Admin",],
      },
    },);
}
