// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character Relationships Routes
 *
 * API endpoints for managing character relationships,
 * standing, trust, and familiarity.
 */
import { Elysia, t, } from "elysia";
import { RelationshipsService, } from "../characters/services/relationships-service";
import { RelationshipNotFoundError, } from "../characters/services/relationships-service/write";
import { can, } from "../users/permissions";
import {
  ActorIdParams,
  ActorTargetParams,
  ErrorResponse,
  RelationshipCreateBody,
  RelationshipEventBody,
  RelationshipResponse,
  RelationshipUpdateBody,
  SuccessResponse,
} from "../validation/schemas";
import { type HandlerOpts, requireActorAccess, } from "./actor-auth";
import { HttpStatus, jsonCreated, jsonError, jsonNoContent, jsonResponse, } from "./http-utils";
import { requestAuth, } from "./http-utils/handler-context";

/**
 * @param ctx
 * @returns the 404 JSON response naming a missing relationship
 */
function relationshipNotFoundResponse(ctx: unknown,): Response {
  return jsonError({
    message: requestAuth(ctx,).t?.("characters.relationshipNotFound",) ?? "Relationship not found",
    status: HttpStatus.NotFound,
  },);
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; } & ... 4 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function characterRelationshipsRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const relationshipsService = RelationshipsService(database,);

  return new Elysia({ name: "character-relationships", },)
    .get(`${prefix}/actors/:actorId/relationships`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, } = ctx.params;
      const worldId = ctx.query.worldId;

      const relationships = await relationshipsService.getRelationships(actorId, worldId,);
      return jsonResponse(relationships,);
    }, {
      params: ActorIdParams,
      response: {
        200: t.Array(RelationshipResponse,),
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "List actor relationships",
        description: "List all relationships for an actor, optionally filtered by world.",
        tags: ["Character Relationships",],
      },
    },)
    .get(`${prefix}/actors/:actorId/relationships/:targetActorId`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, targetActorId, } = ctx.params;
      const worldId = ctx.query.worldId;

      const relationship = await relationshipsService.getRelationship(actorId, targetActorId, worldId,);
      if (!relationship) {
        return relationshipNotFoundResponse(ctx,);
      }

      return jsonResponse(relationship,);
    }, {
      params: ActorTargetParams,
      response: {
        200: RelationshipResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Get actor relationship",
        description: "Get a specific relationship between two actors.",
        tags: ["Character Relationships",],
      },
    },)
    .post(`${prefix}/actors/:actorId/relationships`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, } = ctx.params;
      const {
        target_actor_id,
        relationship_type,
        world_id,
        standing,
        trust,
        familiarity,
        is_bidirectional,
        metadata,
      } = ctx.body;

      if (!target_actor_id || !relationship_type) {
        return jsonError({
          message: "target_actor_id and relationship_type are required",
          status: HttpStatus.BadRequest,
        },);
      }

      // BUG-relationship-bidirectional-reverse-row-grafts-onto-foreign-c:
      // the bidirectional reverse row is inserted with actor_id = target, so
      // an unvalidated target would graft relationship data onto another
      // user's character. Self-reference and missing targets used to slip
      // through as 201 / FK 500.
      if (target_actor_id === actorId) {
        return jsonError({
          message: "an actor cannot have a relationship with itself",
          status: HttpStatus.BadRequest,
        },);
      }

      const target = await database
        .selectFrom("actors",)
        .select("owner_id",)
        .where("id", "=", target_actor_id,)
        .executeTakeFirst();

      if (!target || (target.owner_id !== userId && !can(requestAuth(ctx,).userRole, "admin.character",))) {
        return jsonError({
          message: requestAuth(ctx,).t?.("characters.actorNotFound",) ?? "Actor not found",
          status: HttpStatus.NotFound,
        },);
      }

      const relationshipId = await relationshipsService.createRelationship({
        actorId,
        targetActorId: target_actor_id,
        worldId: world_id ?? ctx.query.worldId,
        relationshipType: relationship_type as Parameters<
          typeof relationshipsService.createRelationship
        >[0]["relationshipType"],
        standing: standing ?? 0,
        trust: trust ?? 0,
        familiarity: familiarity ?? 50,
        isBidirectional: is_bidirectional ?? false,
        metadata,
      },);

      return jsonCreated({ id: relationshipId, },);
    }, {
      params: ActorIdParams,
      body: RelationshipCreateBody,
      response: {
        201: t.Object({ id: t.String(), },),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Create actor relationship",
        description: "Create a new relationship between two actors.",
        tags: ["Character Relationships",],
      },
    },)
    .put(`${prefix}/actors/:actorId/relationships/:targetActorId`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, targetActorId, } = ctx.params;
      const { world_id, relationship_type, standing, trust, familiarity, metadata, } = ctx.body;

      try {
        await relationshipsService.updateRelationship(actorId, targetActorId, world_id ?? ctx.query.worldId, {
          relationshipType: relationship_type as Parameters<
            typeof relationshipsService.createRelationship
          >[0]["relationshipType"],
          standing,
          trust,
          familiarity,
          metadata,
        },);

        return jsonResponse({ ok: true, },);
      } catch (error) {
        if (error instanceof RelationshipNotFoundError) { return relationshipNotFoundResponse(ctx,); }

        throw error;
      }
    }, {
      params: ActorTargetParams,
      body: RelationshipUpdateBody,
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Update actor relationship",
        description: "Update the properties of a relationship between two actors.",
        tags: ["Character Relationships",],
      },
    },)
    .delete(`${prefix}/actors/:actorId/relationships/:targetActorId`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, targetActorId, } = ctx.params;
      const worldId = ctx.query.worldId;

      try {
        await relationshipsService.deleteRelationship(actorId, targetActorId, worldId,);
        return jsonNoContent();
      } catch (error) {
        if (error instanceof RelationshipNotFoundError) { return relationshipNotFoundResponse(ctx,); }

        throw error;
      }
    }, {
      params: ActorTargetParams,
      response: {
        204: t.Void(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Delete actor relationship",
        description: "Delete a relationship between two actors.",
        tags: ["Character Relationships",],
      },
    },)
    .post(`${prefix}/actors/:actorId/relationships/events`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, } = ctx.params;
      const { target_actor_id, event_type, world_id, standing_delta, trust_delta, familiarity_delta, metadata, } =
        ctx.body;

      if (!target_actor_id || !event_type) {
        return jsonError({ message: "target_actor_id and event_type are required", status: HttpStatus.BadRequest, },);
      }

      try {
        await relationshipsService.logEvent({
          actorId,
          targetActorId: target_actor_id,
          worldId: world_id ?? ctx.query.worldId,
          eventType: event_type as Parameters<typeof relationshipsService.logEvent>[0]["eventType"],
          standingDelta: standing_delta ?? 0,
          trustDelta: trust_delta ?? 0,
          familiarityDelta: familiarity_delta ?? 0,
          metadata,
        },);

        return jsonResponse({ ok: true, },);
      } catch (error) {
        if (error instanceof RelationshipNotFoundError) { return relationshipNotFoundResponse(ctx,); }

        throw error;
      }
    }, {
      params: ActorIdParams,
      body: RelationshipEventBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Log relationship event",
        description: "Log a relationship event with deltas for standing, trust, and familiarity.",
        tags: ["Character Relationships",],
      },
    },);
}
