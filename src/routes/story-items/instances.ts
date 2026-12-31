// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 300
// Cohesive instance-route module (list / by-item / transfer routes plus the
// actor-ownership guards); split further only if a new route family lands here.

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { type InstanceUpdatePatch, updateInstance, } from "../../story/items/instance-update";
import { InvalidInstanceUpdateError, ItemWorldMismatchError, } from "../../story/items/types";
import { can, } from "../../users/permissions";
import { uid, } from "../../utils";
import {
  ErrorResponse,
  Id,
  ListResponse,
  StoryItemInstanceBody,
  StoryItemInstanceUpdateBody,
  StoryItemResponse,
} from "../../validation/schemas";
import { HttpStatus, jsonCreated, jsonError, jsonResponse, notFoundResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { checkWorldOwnership, handleInstance, handleInstances, handleTransfer, } from "./handlers";

export const StoryItemInstanceListResponse = ListResponse(StoryItemResponse,);
export const StoryItemInstanceByItemListResponse = ListResponse(StoryItemResponse,);

/**
 * Actor-ownership guard for the instance transfer route, mirroring
 * `resolveActorOwner` in `src/routes/actor-items/service.ts`: 404 an unknown
 * actor, 403 a requester who is neither the actor's `user_id` nor `owner_id`
 * unless they hold `admin.character`.
 * @param database
 * @param actorId
 * @param userId
 * @param userRole
 * @returns a denial Response, or null when the requester may act on the actor
 */
async function denyForeignActor(
  database: Kysely<DB>,
  actorId: string,
  userId: string | null,
  userRole: string | null,
): Promise<Response | null> {
  const actor = await database
    .selectFrom("actors",)
    .select(["user_id", "owner_id",],)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  if (!actor) { return notFoundResponse("Actor",); }
  if (actor.user_id !== userId && actor.owner_id !== userId && !can(userRole, "admin.character",)) {
    return jsonError({ message: "Not allowed", status: HttpStatus.Forbidden, },);
  }

  return null;
}

/**
 * Guard both sides of a transfer symmetrically: an actor-carried source row
 * (`world_items.owner_actor_id`) and a named destination actor (`toActorId`)
 * each require the requester to own that actor (or hold the
 * `admin.character` override). A world owner moving location-to-location
 * rows is unaffected.
 * @param database
 * @param worldId
 * @param instanceId
 * @param toActorId
 * @param userId
 * @param userRole
 */
async function denyForeignTransfer(
  database: Kysely<DB>,
  worldId: string,
  instanceId: string,
  toActorId: string | undefined,
  userId: string | null,
  userRole: string | null,
): Promise<Response | null> {
  const source = await database
    .selectFrom("world_items",)
    .select("owner_actor_id",)
    .where("id", "=", instanceId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!source) { return null; }

  if (source.owner_actor_id) {
    const denied = await denyForeignActor(database, source.owner_actor_id, userId, userRole,);
    if (denied) { return denied; }
  }

  if (toActorId) { return denyForeignActor(database, toActorId, userId, userRole,); }

  return null;
}

/**
 * Guard an existing instance's carried actor on PATCH / DELETE so a world
 * owner cannot mutate an item carried by an actor they do not own.
 * @param database
 * @param worldId
 * @param instanceId
 * @param userId
 * @param userRole
 * @returns a denial Response, or null when the actor is accessible
 */
async function denyForeignInstanceActor(
  database: Kysely<DB>,
  worldId: string,
  instanceId: string,
  userId: string | null,
  userRole: string | null,
): Promise<Response | null> {
  const row = await database
    .selectFrom("world_items",)
    .select("owner_actor_id",)
    .where("id", "=", instanceId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!row?.owner_actor_id) { return null; }
  return denyForeignActor(database, row.owner_actor_id, userId, userRole,);
}

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function storyItemInstanceRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-items-instances", },)
    .post(`${prefix}/worlds/:worldId/item-instances`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;

      if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
        return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
      }

      const { itemId, locationId, ownerActorId, quantity = 1, } = ctx.body;

      const item = await database
        .selectFrom("items",)
        .select("id",)
        .where("id", "=", itemId,)
        .where("world_id", "=", worldId,)
        // Pending definitions cannot spawn instances until approved.
        .where("approved_at", "is not", null,)
        .executeTakeFirst();

      if (!item) {
        return jsonError({ message: "Item not found", status: HttpStatus.NotFound, },);
      }

      if (locationId !== undefined) {
        const location = await database
          .selectFrom("locations",)
          .select("id",)
          .where("id", "=", locationId,)
          .where("world_id", "=", worldId,)
          .executeTakeFirst();

        if (!location) {
          return jsonError({ message: "Location not found", status: HttpStatus.NotFound, },);
        }
      }

      if (ownerActorId) {
        const denied = await denyForeignActor(database, ownerActorId, userId, userRole,);
        if (denied) { return denied; }
      }

      const id = uid();
      await database
        .insertInto("world_items",)
        .values({
          id,
          world_id: worldId,
          item_id: itemId,
          location_id: locationId ?? null,
          owner_actor_id: ownerActorId ?? null,
          quantity,
          visibility: "visible",
          respawnable: 0,
        },)
        .execute();

      return jsonCreated({ id, },);
    }, {
      params: t.Object({ worldId: Id, },),
      body: StoryItemInstanceBody,
      response: {
        201: t.Object({ id: t.String(), },),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Place item in world",
        description: "Place an item instance at a location in a world.",
        tags: ["Story Items",],
      },
    },)
    .get(`${prefix}/worlds/:worldId/item-instances`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;

      if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
        return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
      }

      const locationId = ctx.query?.locationId as string | undefined;
      let query = database.selectFrom("world_items",).selectAll().where("world_id", "=", worldId,);
      if (locationId) {
        query = query.where("location_id", "=", locationId,);
      }

      const instances = await query.execute();
      return jsonResponse(instances,);
    }, {
      params: t.Object({ worldId: Id, },),
      response: {
        200: t.Array(t.Any(),),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List item instances",
        description: "List all item instances in a world, optionally filtered by location.",
        tags: ["Story Items",],
      },
    },)
    .get(`${prefix}/worlds/:worldId/items/:itemId/instances`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, itemId, } = ctx.params;
      return handleInstances(database, worldId, itemId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, itemId: Id, },),
      response: {
        200: t.Array(t.Any(),),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List instances of item",
        description: "List all placed instances of a specific item definition in a world.",
        tags: ["Story Items",],
      },
    },)
    .post(`${prefix}/worlds/:worldId/item-instances/:instanceId/transfer`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, instanceId, } = ctx.params;
      const body = ctx.body as Record<string, unknown>;
      const toActorId = typeof body.toActorId === "string" ? body.toActorId : undefined;

      // Both sides of the transfer are guarded symmetrically: a requester who
      // is not the source-carried actor's owner (nor admin) may neither take
      // the item nor dump it into a location.
      const actorDenied = await denyForeignTransfer(
        database,
        worldId,
        instanceId,
        toActorId,
        userId,
        userRole,
      );

      if (actorDenied) { return actorDenied; }

      return handleTransfer(database, worldId, instanceId, userId, userRole, body,);
    }, {
      params: t.Object({ worldId: Id, instanceId: Id, },),
      response: {
        200: t.Object({
          success: t.Boolean(),
          fromRemaining: t.Number(),
          toQuantity: t.Number(),
          transferred: t.Number(),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Transfer item instance",
        description:
          "Transfer an item instance between locations or actors. Transfers touching an actor — as carried source or destination — require the requester to own that actor (or hold admin.character).",
        tags: ["Story Items",],
      },
    },)
    .patch(`${prefix}/worlds/:worldId/item-instances/:instanceId`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, instanceId, } = ctx.params;

      if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
        return jsonError({ message: "Item instance not found", status: HttpStatus.NotFound, },);
      }

      const actorDenied = await denyForeignInstanceActor(database, worldId, instanceId, userId, userRole,);
      if (actorDenied) { return actorDenied; }

      try {
        const updated = await updateInstance(
          { db: database, },
          instanceId,
          worldId,
          ctx.body as InstanceUpdatePatch,
        );

        return jsonResponse(updated,);
      } catch (error) {
        if (error instanceof ItemWorldMismatchError) {
          return jsonError({ message: "Item instance not found", status: HttpStatus.NotFound, },);
        }

        if (error instanceof InvalidInstanceUpdateError) {
          return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
        }

        throw error;
      }
    }, {
      params: t.Object({ worldId: Id, instanceId: Id, },),
      body: StoryItemInstanceUpdateBody,
      response: {
        200: StoryItemResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update item instance",
        description:
          "Update an item instance's quantity, visibility, or durability. Identity and ownership changes go through transfer.",
        tags: ["Story Items",],
      },
    },)
    .delete(`${prefix}/worlds/:worldId/item-instances/:instanceId`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, instanceId, } = ctx.params;
      const actorDenied = await denyForeignInstanceActor(database, worldId, instanceId, userId, userRole,);
      if (actorDenied) { return actorDenied; }
      return handleInstance(database, worldId, instanceId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, instanceId: Id, },),
      response: {
        204: t.Void(),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Destroy item instance",
        description: "Destroy an item instance from the world.",
        tags: ["Story Items",],
      },
    },);
}
