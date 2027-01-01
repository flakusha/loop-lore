// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fractal locations — tree view + actor position endpoints.
 * Split from fractal-travel-routes.ts so both files stay under the 250L
 * size-strict gate.
 */
import { Elysia, t, } from "elysia";
import { ActorPositionService, type LocationTreeNode, LocationTreeService, } from "../../locations";
import { LocationEdgeError, } from "../../locations/edge-core";
import { assertReachableHop, } from "../../locations/hop-validation";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { resolveActorAccess, } from "../actor-access";
import {
  extractAuth,
  HttpStatus,
  jsonError,
  jsonResponse,
  routeDetail,
  routeErrors,
  unauthorizedResponse,
} from "../http-utils";
import { requireWorldAccess, requireWorldOwner, } from "./access";
import { WorldRouteError, worldRouteErrorResponse, } from "./route-errors";
import type { HandleOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function fractalLocationsRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;
  const tree = new LocationTreeService(database,);
  const positions = new ActorPositionService(database,);

  /** Location row scoped to the world — existence check shared by nav endpoints. */
  async function locationInWorld(worldId: string, locId: string,) {
    return database
      .selectFrom("locations",)
      .select(["id", "parent_location_id", "path",],)
      .where("id", "=", locId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();
  }

  return new Elysia({ name: "worlds-fractal-locations", },)
    .get(
      `${prefix}/worlds/:worldId/locations/tree`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        const nodes = await tree.tree(ctx.params.worldId,);
        return jsonResponse({ data: nodes, },);
      },
      {
        response: {
          200: t.Object({ data: t.Array(t.Any(),), },),
          500: ErrorResponse,
          ...routeErrors(),
        },
        ...routeDetail({
          summary: "Recursive location tree",
          description: "All locations in a world as a parent/child tree using recursive CTE.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/actors/:actorId/position`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const physLoc = await database.selectFrom("locations",).select(["world_id",],).where(
          "id",
          "=",
          ctx.body.physicalLocationId,
        ).executeTakeFirst();

        if (!physLoc) { return jsonError({ message: "physical location not found", status: HttpStatus.NotFound, },); }
        const worldErr = await requireWorldOwner(database, physLoc.world_id, userId, userRole,);
        if (worldErr) { return worldErr; }
        if (typeof userId !== "string") { return unauthorizedResponse(); }
        const actorDenied = await resolveActorAccess(database, ctx.params.actorId, userId,);
        if (actorDenied && (actorDenied.status !== 403 || !can(userRole, "admin.character",))) {
          return actorDenied;
        }

        try {
          // Same-world + adjacency, matching the player edge-hop. The route is
          // already world-owner/admin gated (requireWorldOwner above), which is
          // the privilege travel() grants bypassDiscovery: the discovery latch
          // is skipped, adjacency never is. An actor with no position yet is
          // being placed, not moved.
          const spatial = await database
            .selectFrom("locations",)
            .select("world_id",)
            .where("id", "=", ctx.body.spatialLocationId,)
            .executeTakeFirst();

          if (!spatial) { throw new WorldRouteError("not_found", "location(s) not found",); }
          if (spatial.world_id !== physLoc.world_id) {
            throw new WorldRouteError("invalid", "physical and spatial locations must share a world",);
          }

          const current = await positions.getPosition(ctx.params.actorId,);
          await assertReachableHop(database, {
            worldId: physLoc.world_id,
            fromId: current?.physicalLocationId ?? null,
            toId: ctx.body.physicalLocationId,
            actorId: ctx.params.actorId,
            bypassDiscovery: true,
          },);

          await positions.setPosition(ctx.params.actorId, ctx.body.physicalLocationId, ctx.body.spatialLocationId,);
          return jsonResponse({ ok: true, },);
        } catch (error) {
          if (error instanceof LocationEdgeError) {
            return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
          }

          return worldRouteErrorResponse(error, "Failed to set actor position",);
        }
      },
      {
        body: t.Object({
          physicalLocationId: t.String(),
          spatialLocationId: t.String(),
        },),
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          400: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
          ...routeErrors(),
        },
        ...routeDetail({
          summary: "Set actor position",
          description: "Place an actor at (physical, spatial) location pair. Same world enforced server-side.",
          tags: ["Worlds",],
        },),
      },
    )
    .get(
      `${prefix}/actors/:actorId/position`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const pos = await positions.getPosition(ctx.params.actorId,);
        if (!pos) { return jsonError({ message: "actor position not found", status: HttpStatus.NotFound, },); }
        const worldErr = await requireWorldAccess(database, pos.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        return jsonResponse({ data: pos, },);
      },
      {
        response: { 200: t.Object({ data: t.Any(), },), 500: ErrorResponse, ...routeErrors(), },
        ...routeDetail({
          summary: "Get actor position",
          description: "Returns physical + spatial location ids and the entered_at timestamp.",
          tags: ["Worlds",],
        },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/locations/:locId/ancestors`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        const loc = await locationInWorld(ctx.params.worldId, ctx.params.locId,);
        if (!loc) { return jsonError({ message: "location not found", status: HttpStatus.NotFound, },); }
        const nodes = await tree.getAncestors(loc.id,);
        return jsonResponse({ data: nodes, },);
      },
      {
        response: {
          200: t.Object({ data: t.Array(t.Any(),), },),
          500: ErrorResponse,
          ...routeErrors(),
        },
        ...routeDetail({
          summary: "Location ancestors",
          description: "Ancestors of a location, root-most first, excluding itself.",
          tags: ["Worlds",],
        },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/locations/:locId/descendants`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        const loc = await locationInWorld(ctx.params.worldId, ctx.params.locId,);
        if (!loc) { return jsonError({ message: "location not found", status: HttpStatus.NotFound, },); }
        const nodes = await tree.getDescendants(loc.id,);
        return jsonResponse({ data: nodes, },);
      },
      {
        response: {
          200: t.Object({ data: t.Array(t.Any(),), },),
          500: ErrorResponse,
          ...routeErrors(),
        },
        ...routeDetail({
          summary: "Location descendants",
          description: "All locations below a location, breadth-first, excluding itself.",
          tags: ["Worlds",],
        },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/locations/:locId/path`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        const loc = await locationInWorld(ctx.params.worldId, ctx.params.locId,);
        if (!loc) { return jsonError({ message: "location not found", status: HttpStatus.NotFound, },); }
        const ancestors = await tree.getAncestors(loc.id,);
        const self: LocationTreeNode = {
          id: loc.id,
          parent_location_id: loc.parent_location_id,
          path: loc.path,
          depth: ancestors.length,
        };

        return jsonResponse({ data: [...ancestors, self,], },);
      },
      {
        response: {
          200: t.Object({ data: t.Array(t.Any(),), },),
          500: ErrorResponse,
          ...routeErrors(),
        },
        ...routeDetail({
          summary: "Location path",
          description: "Root-to-leaf breadcrumb path: ancestors followed by the location itself.",
          tags: ["Worlds",],
        },),
      },
    );
}
