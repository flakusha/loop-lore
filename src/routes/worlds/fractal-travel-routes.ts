// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fractal travel-routes endpoints. Split from fractal-locations-routes.ts
 * so both files stay under the 250L size-strict gate.
 *
 *   GET    /api/worlds/:worldId/travel-routes
 *   POST   /api/worlds/:worldId/travel-routes
 *   GET    /api/worlds/:worldId/travel-routes/:routeId
 *   POST   /api/worlds/:worldId/travel-routes/:routeId/stops
 *   DELETE /api/worlds/:worldId/travel-routes/:routeId/stops/:stopId
 *   POST   /api/worlds/:worldId/travel-routes/:routeId/attach/:locId
 *   DELETE /api/worlds/:worldId/travel-routes/:routeId/attach/:locId
 */
import { Elysia, t, } from "elysia";
import { TravelRouteService, } from "../../locations";
import { getLogger, } from "../../logger";
import { ErrorResponse, } from "../../validation/schemas";
import {
  extractAuth,
  HttpStatus,
  internalError,
  jsonCreated,
  jsonError,
  jsonResponse,
  routeSpec,
} from "../http-utils";
import { requireWorldAccess, requireWorldOwner, } from "./access";
import { WorldRouteError, worldRouteErrorResponse, } from "./route-errors";
import type { HandleOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & ... 5 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function fractalTravelRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;
  const routes = new TravelRouteService(database,);

  return new Elysia({ name: "worlds-fractal-travel", },)
    .get(
      `${prefix}/worlds/:worldId/travel-routes`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        const list = await routes.listRoutes(ctx.params.worldId,);
        return jsonResponse({ data: list, },);
      },
      routeSpec({
        response: { 200: t.Object({ data: t.Array(t.Any(),), },), 500: ErrorResponse, },
        summary: "List travel routes",
        description: "All travel routes defined in a world.",
        tags: ["Worlds",],
      },),
    )
    .post(
      `${prefix}/worlds/:worldId/travel-routes`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        try {
          const id = await routes.createRoute({
            worldId: ctx.params.worldId,
            name: ctx.body.name,
            kind: ctx.body.kind as Parameters<typeof routes.createRoute>[0]["kind"],
            loop: ctx.body.loop ?? false,
            secondsPerUnit: ctx.body.secondsPerUnit ?? 60,
            waypoints: ctx.body.waypoints as Parameters<typeof routes.createRoute>[0]["waypoints"],
          },);

          return jsonCreated({ id, },);
        } catch (error) {
          return internalError(getLogger(), "Failed to create travel route", error,);
        }
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1, maxLength: 200, },),
          kind: t.String({ minLength: 1, maxLength: 40, },),
          loop: t.Optional(t.Boolean(),),
          secondsPerUnit: t.Optional(t.Number({ minimum: 1, maximum: 86400, },),),
          waypoints: t.Optional(t.Array(t.String(),),),
        },),
        ...routeSpec({
          response: {
            201: t.Object({ id: t.String(), },),
            400: ErrorResponse,
            422: ErrorResponse,
            500: ErrorResponse,
          },
          summary: "Create travel route",
          description: "Create a new travel route. kind ∈ sea/road/air/rail/custom.",
          tags: ["Worlds",],
        },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/travel-routes/:routeId`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        const route = await routes.getRoute(ctx.params.worldId, ctx.params.routeId,);
        if (!route) { return jsonError({ message: "route not found", status: HttpStatus.NotFound, },); }
        const stops = await routes.listStops(ctx.params.routeId,);
        return jsonResponse({ data: { ...route, stops, }, },);
      },
      routeSpec({
        response: { 200: t.Object({ data: t.Any(), },), 500: ErrorResponse, },
        summary: "Get travel route with stops",
        description: "Detail view of a travel route including ordered stops.",
        tags: ["Worlds",],
      },),
    )
    .post(
      `${prefix}/worlds/:worldId/travel-routes/:routeId/stops`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        // The route must belong to THIS world (cross-world mutation guard).
        const route = await routes.getRoute(ctx.params.worldId, ctx.params.routeId,);
        if (!route) { return jsonError({ message: "route not found", status: HttpStatus.NotFound, },); }
        try {
          const location = await database
            .selectFrom("locations",)
            .select("world_id",)
            .where("id", "=", ctx.body.locationId,)
            .executeTakeFirst();

          if (!location) { throw new WorldRouteError("not_found", "Location not found",); }
          if (location.world_id !== ctx.params.worldId) {
            throw new WorldRouteError("invalid", "Location does not belong to this world",);
          }

          const stopId = await routes.addStop({
            routeId: ctx.params.routeId,
            locationId: ctx.body.locationId,
            stopOrder: ctx.body.stopOrder,
            dwellSeconds: ctx.body.dwellSeconds,
            coordX: ctx.body.coordX,
            coordY: ctx.body.coordY,
            coordZ: ctx.body.coordZ,
          },);

          return jsonCreated({ id: stopId, },);
        } catch (error) {
          return worldRouteErrorResponse(error, "Failed to add route stop",);
        }
      },
      {
        body: t.Object({
          locationId: t.String(),
          stopOrder: t.Number({ minimum: 0, },),
          dwellSeconds: t.Optional(t.Number({ minimum: 0, maximum: 86400, },),),
          coordX: t.Optional(t.Number(),),
          coordY: t.Optional(t.Number(),),
          coordZ: t.Optional(t.Number(),),
        },),
        ...routeSpec({
          response: {
            201: t.Object({ id: t.String(), },),
            400: ErrorResponse,
            422: ErrorResponse,
            500: ErrorResponse,
          },
          summary: "Add stop to route",
          description: "Append a stop to a travel route. World-scoped; cross-world stops rejected.",
          tags: ["Worlds",],
        },),
      },
    )
    .delete(
      `${prefix}/worlds/:worldId/travel-routes/:routeId/stops/:stopId`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        // BUG-travel-route-stop-delete: the stop must belong to a route in
        // THIS world — 404 when the route id doesn't resolve under it.
        const route = await routes.getRoute(ctx.params.worldId, ctx.params.routeId,);
        if (!route) { return jsonError({ message: "route not found", status: HttpStatus.NotFound, },); }
        try {
          await routes.removeStop(ctx.params.routeId, ctx.params.stopId,);
          return new Response(null, { status: 204, },);
        } catch (error) {
          return internalError(getLogger(), "Failed to remove route stop", error,);
        }
      },
      routeSpec({
        response: { 204: t.Void(), 500: ErrorResponse, },
        summary: "Remove stop from route",
        description: "Delete a stop by id, scoped to the route.",
        tags: ["Worlds",],
      },),
    )
    .post(
      `${prefix}/worlds/:worldId/travel-routes/:routeId/attach/:locId`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        const route = await routes.getRoute(ctx.params.worldId, ctx.params.routeId,);
        if (!route) { return jsonError({ message: "route not found", status: HttpStatus.NotFound, },); }
        try {
          const location = await database
            .selectFrom("locations",)
            .select(["world_id", "kind", "mobility_mode",],)
            .where("id", "=", ctx.params.locId,)
            .executeTakeFirst();

          if (!location) { throw new WorldRouteError("not_found", "Location not found",); }
          if (location.world_id !== ctx.params.worldId) {
            throw new WorldRouteError("invalid", "Location does not belong to this world",);
          }

          if (location.kind !== "transport") {
            throw new WorldRouteError("invalid", "Location must be a transport",);
          }

          if (location.mobility_mode === "static") {
            throw new WorldRouteError("invalid", "Transport must not be static",);
          }

          await routes.attachTransport(ctx.params.locId, ctx.params.routeId,);
          return jsonResponse({ ok: true, },);
        } catch (error) {
          return worldRouteErrorResponse(error, "Failed to attach transport",);
        }
      },
      routeSpec({
        response: { 200: t.Object({ ok: t.Boolean(), },), 400: ErrorResponse, 500: ErrorResponse, },
        summary: "Attach transport to route",
        description: "Bind a transport location (kind=transport) to a route so its travel_progress advances.",
        tags: ["Worlds",],
      },),
    )
    .delete(
      `${prefix}/worlds/:worldId/travel-routes/:routeId/attach/:locId`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        const route = await routes.getRoute(ctx.params.worldId, ctx.params.routeId,);
        if (!route) { return jsonError({ message: "route not found", status: HttpStatus.NotFound, },); }
        try {
          await routes.detachTransport(ctx.params.locId, ctx.params.routeId,);
          return new Response(null, { status: 204, },);
        } catch (error) {
          return internalError(getLogger(), "Failed to detach transport", error,);
        }
      },
      routeSpec({
        response: { 204: t.Void(), 500: ErrorResponse, },
        summary: "Detach transport from route",
        description: "Clear current_route_id; transport stops advancing.",
        tags: ["Worlds",],
      },),
    );
}
