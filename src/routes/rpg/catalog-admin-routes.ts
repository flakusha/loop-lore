// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin/GM force spawn/cull routes over the bestiary catalog layer:
 *
 *   POST /api/admin/bestiary-catalog/:entryId/force-spawn
 *   POST /api/admin/bestiary-catalog/:entryId/force-cull
 *
 * Distinct from the legacy `/api/admin/bestiary/:speciesId/force-*` routes
 * (src/routes/rpg/bestiary-admin.ts), which converge the monster_templates /
 * monster_spawns layer. Both require `admin.system`; the world resolves from
 * the entry (`bestiary_entries.world_id`), never from the client.
 */
import { Elysia, } from "elysia";
import {
  forceCullCatalogEntry,
  forceSpawnCatalogEntry,
  InvalidCatalogAdminCountError,
} from "../../rpg/catalog-admin";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import {
  internalError,
  jsonError,
  jsonResponse,
  notFoundResponse,
  requirePermissionUserId,
} from "../http-utils";
import { ErrorCode, HttpStatus, } from "../http-utils/status";
import {
  catalogAdminEntryParams,
  catalogAdminForceBody,
} from "./catalog-admin-schemas";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

const errorResponses = {
  200: SuccessResponse,
  400: ErrorResponse,
  401: ErrorResponse,
  403: ErrorResponse,
  404: ErrorResponse,
  422: ErrorResponse,
};

/** Handler-visible request shape for the force routes. */
interface ForceCtx {
  params: { entryId: string };
  body: { locationId: string; count: number; reason: string };
  userId?: string | null;
  userRole?: string | null;
  t?: (key: string,) => string;
}

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns the catalog admin force spawn/cull plugin
 */
export function catalogAdminRoutes({ database, }: HandlerOpts, prefix = "/api",): Elysia {
  const R = `${prefix}/admin/bestiary-catalog`;

  /**
   * @param ctx
   * @param mode
   */
  async function force(ctx: ForceCtx, mode: "force-spawn" | "force-cull",) {
    const adminId = requirePermissionUserId(ctx, "admin.system",);
    if (typeof adminId !== "string") { return adminId; }

    // The world comes from the ENTRY so the client cannot redirect a spawn
    // into another world's location.
    const entry = await database.selectFrom("bestiary_entries",).select("world_id",)
      .where("id", "=", ctx.params.entryId,).executeTakeFirst();

    if (!entry) { return notFoundResponse("Catalog entry",); }

    const options = {
      db: database,
      worldId: entry.world_id,
      entryId: ctx.params.entryId,
      locationId: ctx.body.locationId,
      count: ctx.body.count,
      reason: ctx.body.reason.trim(),
      userId: adminId,
      now: new Date(),
    };

    try {
      const result = mode === "force-spawn"
        ? await forceSpawnCatalogEntry(options,)
        : await forceCullCatalogEntry(options,);

      if (!result) { return notFoundResponse("Location",); }
      return jsonResponse(result,);
    } catch (error) {
      if (error instanceof InvalidCatalogAdminCountError) {
        return jsonError({
          message: error.message,
          status: HttpStatus.UnprocessableEntity,
          code: ErrorCode.ValidationError,
        },);
      }

      return internalError(log(), `Failed to ${mode} catalog entry`, error,);
    }
  }

  return new Elysia({ name: "rpg-catalog-admin", },)
    // ── Admin force spawn (catalog layer) ─────────────────
    .post(`${R}/:entryId/force-spawn`, (ctx,) => force(ctx as ForceCtx, "force-spawn",), {
      params: catalogAdminEntryParams,
      body: catalogAdminForceBody,
      response: errorResponses,
      detail: {
        summary: "Force-spawn a catalog entry at a location",
        description:
          "Admin-only delta increment of a catalog entry's population at a location, capped by the entry's repopulation cap when its generation rule defines one, with an audit entry.",
        tags: ["RPG", "Bestiary", "Admin",],
      },
    },)
    // ── Admin force cull (catalog layer) ──────────────────
    .post(`${R}/:entryId/force-cull`, (ctx,) => force(ctx as ForceCtx, "force-cull",), {
      params: catalogAdminEntryParams,
      body: catalogAdminForceBody,
      response: errorResponses,
      detail: {
        summary: "Force-cull a catalog entry at a location",
        description:
          "Admin-only delta decrement of a catalog entry's population at a location, floored at 0, with an audit entry.",
        tags: ["RPG", "Bestiary", "Admin",],
      },
    },);
}
