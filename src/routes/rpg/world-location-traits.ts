// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 306

/**
 * World & Location Traits Routes.
 *
 * Layer 2 (world) and Layer 3 (location) trait management backed by
 * `WorldLocationTraitsService` (src/rpg/world-location-traits):
 *   GET/POST   /api/rpg/world-location-traits/worlds/:worldId?actorId=
 *   PUT/DELETE /api/rpg/world-location-traits/world/:id
 *   GET/POST   /api/rpg/world-location-traits/locations/:locationId?actorId=
 *   PUT/DELETE /api/rpg/world-location-traits/location/:id
 *   GET        /api/rpg/world-location-traits/actors/:actorId
 *
 * Actor-scoped routes are gated via `requireActorAccess` so the caller must
 * own the actor (or be admin/solo).
 */
import { Elysia, t, } from "elysia";
import { WorldLocationTraitsService, } from "../../rpg/world-location-traits";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { badRequestResponse, internalError, jsonResponse, notFoundResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireNsfwActorAccess, } from "../nsfw/shared";
import { requireWorldOwner, } from "../worlds/access";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";
import { requireTraitActorAccess, } from "./world-location-traits-access";
import {
  actorIdQuery,
  idParams,
  locationTraitBody,
  updateLocationTraitBody,
  updateWorldTraitBody,
  worldTraitBody,
} from "./world-location-traits-schemas";

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function worldLocationTraitsRoutes({ database, }: HandlerOpts, prefix = "/api",): Elysia {
  const svc = (): WorldLocationTraitsService => new WorldLocationTraitsService(database,);
  const R = `${prefix}/rpg/world-location-traits`;
  const resolveLocationWorldId = async (locationId: string,): Promise<string | undefined> => {
    const location = await database
      .selectFrom("locations",)
      .select("world_id",)
      .where("id", "=", locationId,)
      .executeTakeFirst();

    return location?.world_id;
  };

  return new Elysia({ name: "rpg-world-location-traits", },)
    // ── World traits: list ───────────────────────────────
    .get(`${R}/worlds/:worldId`, async (ctx,) => {
      const { actorId, } = ctx.query as { actorId: string };
      const userId = await requireNsfwActorAccess(
        database,
        actorId,
        requestAuth(ctx,),
      );

      if (typeof userId !== "string") { return userId; }
      const denied = await requireWorldOwner(database, ctx.params.worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }
      try {
        const traits = await svc().getWorldTraits(actorId, ctx.params.worldId,);
        return jsonResponse({ traits, },);
      } catch (error) {
        return internalError(log(), "Failed to list world traits", error,);
      }
    }, {
      params: t.Object({ worldId: t.String(), },),
      query: actorIdQuery,
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List world traits",
        description: "Get all traits for an actor within a world.",
        tags: ["RPG", "World & Location Traits",],
      },
    },)
    // ── World traits: create ─────────────────────────────
    .post(`${R}/worlds/:worldId`, async (ctx,) => {
      const body = ctx.body as { actor_id: string; world_id: string };
      const userId = await requireNsfwActorAccess(
        database,
        body.actor_id,
        requestAuth(ctx,),
      );

      if (typeof userId !== "string") { return userId; }
      if (body.world_id !== ctx.params.worldId) {
        return badRequestResponse("Body world_id must match path worldId",);
      }

      const denied = await requireWorldOwner(database, ctx.params.worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }
      try {
        const trait = await svc().createWorldTrait(ctx.body as never,);
        return jsonResponse(trait, 201,);
      } catch (error) {
        return internalError(log(), "Failed to create world trait", error,);
      }
    }, {
      params: t.Object({ worldId: t.String(), },),
      body: worldTraitBody,
      response: {
        201: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Create world trait",
        description: "Create a trait for an actor within a world.",
        tags: ["RPG", "World & Location Traits",],
      },
    },)
    // ── World trait: update ──────────────────────────────
    .put(`${R}/world/:id`, async (ctx,) => {
      try {
        const access = await requireTraitActorAccess(database, "character_world_traits", ctx.params.id, ctx,);
        if (typeof access !== "string") { return access; }
        const trait = await svc().updateWorldTrait(ctx.params.id, ctx.body as never,);
        if (!trait) { return notFoundResponse("World trait",); }
        return jsonResponse(trait,);
      } catch (error) {
        return internalError(log(), "Failed to update world trait", error,);
      }
    }, {
      params: idParams,
      body: updateWorldTraitBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update world trait",
        description: "Update a world trait by id.",
        tags: ["RPG", "World & Location Traits",],
      },
    },)
    // ── World trait: delete ──────────────────────────────
    .delete(`${R}/world/:id`, async (ctx,) => {
      try {
        const access = await requireTraitActorAccess(database, "character_world_traits", ctx.params.id, ctx,);
        if (typeof access !== "string") { return access; }
        const ok = await svc().deleteWorldTrait(ctx.params.id,);
        if (!ok) { return notFoundResponse("World trait",); }
        return jsonResponse({ ok: true, },);
      } catch (error) {
        return internalError(log(), "Failed to delete world trait", error,);
      }
    }, {
      params: idParams,
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Delete world trait",
        description: "Delete a world trait by id.",
        tags: ["RPG", "World & Location Traits",],
      },
    },)
    // ── Location traits: list ────────────────────────────
    .get(`${R}/locations/:locationId`, async (ctx,) => {
      const { actorId, } = ctx.query as { actorId: string };
      const userId = await requireNsfwActorAccess(
        database,
        actorId,
        requestAuth(ctx,),
      );

      if (typeof userId !== "string") { return userId; }
      const worldId = await resolveLocationWorldId(ctx.params.locationId,);
      if (!worldId) { return notFoundResponse("Location",); }
      const denied = await requireWorldOwner(database, worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }
      try {
        const traits = await svc().getLocationTraits(actorId, ctx.params.locationId,);
        return jsonResponse({ traits, },);
      } catch (error) {
        return internalError(log(), "Failed to list location traits", error,);
      }
    }, {
      params: t.Object({ locationId: t.String(), },),
      query: actorIdQuery,
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List location traits",
        description: "Get all traits for an actor within a location.",
        tags: ["RPG", "World & Location Traits",],
      },
    },)
    // ── Location traits: create ──────────────────────────
    .post(`${R}/locations/:locationId`, async (ctx,) => {
      const body = ctx.body as { actor_id: string; location_id: string };
      const userId = await requireNsfwActorAccess(
        database,
        body.actor_id,
        requestAuth(ctx,),
      );

      if (typeof userId !== "string") { return userId; }
      if (body.location_id !== ctx.params.locationId) {
        return badRequestResponse("Body location_id must match path locationId",);
      }

      const worldId = await resolveLocationWorldId(ctx.params.locationId,);
      if (!worldId) { return notFoundResponse("Location",); }
      const denied = await requireWorldOwner(database, worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }
      try {
        const trait = await svc().createLocationTrait(ctx.body as never,);
        return jsonResponse(trait, 201,);
      } catch (error) {
        return internalError(log(), "Failed to create location trait", error,);
      }
    }, {
      params: t.Object({ locationId: t.String(), },),
      body: locationTraitBody,
      response: {
        201: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Create location trait",
        description: "Create a trait for an actor within a location.",
        tags: ["RPG", "World & Location Traits",],
      },
    },)
    // ── Location trait: update ───────────────────────────
    .put(`${R}/location/:id`, async (ctx,) => {
      try {
        const access = await requireTraitActorAccess(database, "character_location_traits", ctx.params.id, ctx,);
        if (typeof access !== "string") { return access; }
        const trait = await svc().updateLocationTrait(ctx.params.id, ctx.body as never,);
        if (!trait) { return notFoundResponse("Location trait",); }
        return jsonResponse(trait,);
      } catch (error) {
        return internalError(log(), "Failed to update location trait", error,);
      }
    }, {
      params: idParams,
      body: updateLocationTraitBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update location trait",
        description: "Update a location trait by id.",
        tags: ["RPG", "World & Location Traits",],
      },
    },)
    // ── Location trait: delete ───────────────────────────
    .delete(`${R}/location/:id`, async (ctx,) => {
      try {
        const access = await requireTraitActorAccess(database, "character_location_traits", ctx.params.id, ctx,);
        if (typeof access !== "string") { return access; }
        const ok = await svc().deleteLocationTrait(ctx.params.id,);
        if (!ok) { return notFoundResponse("Location trait",); }
        return jsonResponse({ ok: true, },);
      } catch (error) {
        return internalError(log(), "Failed to delete location trait", error,);
      }
    }, {
      params: idParams,
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Delete location trait",
        description: "Delete a location trait by id.",
        tags: ["RPG", "World & Location Traits",],
      },
    },)
    // ── Aggregate: actor's all traits ────────────────────
    .get(`${R}/actors/:actorId`, async (ctx,) => {
      const userId = await requireNsfwActorAccess(
        database,
        ctx.params.actorId,
        requestAuth(ctx,),
      );

      if (typeof userId !== "string") { return userId; }
      try {
        const result = await svc().getAllTraitsForActor(ctx.params.actorId,);
        return jsonResponse(result,);
      } catch (error) {
        return internalError(log(), "Failed to get actor traits", error,);
      }
    }, {
      params: t.Object({ actorId: t.String(), },),
      response: { 200: SuccessResponse, 401: ErrorResponse, 403: ErrorResponse, 422: ErrorResponse, },
      detail: {
        summary: "Get all traits for actor",
        description: "Get all world and location traits for an actor.",
        tags: ["RPG", "World & Location Traits",],
      },
    },);
}
