// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { LocationNsfwService, } from "../../rpg/location-nsfw/service";
import { ErrorResponse, } from "../../validation/schemas";
import { internalError, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireWorldAccess, requireWorldOwner, } from "../worlds/access";
import {
  log,
  nsfwAccessErrorResponse,
  requireNsfwRouteAccess,
} from "./shared";
import type { HandlerOpts, } from "./types";

async function resolveLocationWorld(
  ctx: { params: { locationId: string } },
  database: HandlerOpts["database"],
  userId: string,
  guard: typeof requireWorldAccess | typeof requireWorldOwner,
): Promise<Response | null> {
  const location = await database
    .selectFrom("locations",)
    .select("world_id",)
    .where("id", "=", ctx.params.locationId,)
    .executeTakeFirst();

  if (!location) { return jsonError("Location not found", 404,); }
  return guard(database, location.world_id, userId, requestAuth(ctx,).userRole,);
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { location: { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function locationRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  const locationService = new LocationNsfwService(database,);

  return (
    new Elysia({ name: "nsfw-location", },)
      .get(
        `${prefix}/nsfw/location/:locationId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            // Read scope mirrors the mutation guard: the location's world
            // decides who may see its NSFW config.
            const worldErr = await resolveLocationWorld(ctx, database, userId, requireWorldAccess,);
            if (worldErr) { return worldErr; }
            const configObj = await locationService.getConfig(ctx.params.locationId,);
            return jsonResponse(configObj,);
          } catch (error) {
            return internalError(log(), "Failed to get location config", error,);
          }
        },
        {
          response: {
            200: t.Any(),
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            500: ErrorResponse,
          },
        },
      )
      .put(
        `${prefix}/nsfw/location/:locationId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            // Mutation guard: only the owner (or admin via capability) of the
            // world this location belongs to may rewrite its NSFW config.
            const worldErr = await resolveLocationWorld(ctx, database, userId, requireWorldOwner,);
            if (worldErr) { return worldErr; }
            const body = ctx.body as Record<string, unknown>;
            const success = await locationService.updateConfig(ctx.params.locationId, body,);

            return jsonResponse({ success, },);
          } catch (error) {
            return internalError(log(), "Failed to update location config", error,);
          }
        },
        {
          response: {
            200: t.Any(),
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            500: ErrorResponse,
          },
        },
      )
  );
}
