// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import { LocationNsfwService, } from "../../rpg/location-nsfw/service";
import { internalError, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireWorldAccess, requireWorldOwner, } from "../worlds/access";
import {
  log,
  nsfwAccessErrorResponse,
  requireNsfwRouteAccess,
} from "./shared";
import type { HandlerOpts, } from "./types";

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
            const location = await database
              .selectFrom("locations",)
              .select("world_id",)
              .where("id", "=", ctx.params.locationId,)
              .executeTakeFirst();

            if (!location) { return jsonError("Location not found", 404,); }
            const worldErr = await requireWorldAccess(database, location.world_id, userId, requestAuth(ctx,).userRole,);
            if (worldErr) { return worldErr; }
            const configObj = await locationService.getConfig(ctx.params.locationId,);
            return jsonResponse(configObj,);
          } catch (error) {
            return internalError(log(), "Failed to get location config", error,);
          }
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
            const location = await database
              .selectFrom("locations",)
              .select("world_id",)
              .where("id", "=", ctx.params.locationId,)
              .executeTakeFirst();

            if (!location) { return jsonError("Location not found", 404,); }
            const worldErr = await requireWorldOwner(database, location.world_id, userId, requestAuth(ctx,).userRole,);
            if (worldErr) { return worldErr; }
            const body = ctx.body as Record<string, unknown>;
            const success = await locationService.updateConfig(
              ctx.params.locationId,
              body,
            );

            return jsonResponse({ success, },);
          } catch (error) {
            return internalError(log(), "Failed to update location config", error,);
          }
        },
      )
  );
}
