// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { type InstanceUpdatePatch, updateInstance, } from "../../story/items/instance-update";
import { InvalidInstanceUpdateError, ItemWorldMismatchError, } from "../../story/items/types";
import { uid, } from "../../utils";
import {
  ErrorResponse,
  Id,
  ListResponse,
  StoryItemInstanceBody,
  StoryItemInstanceUpdateBody,
  StoryItemResponse,
} from "../../validation/schemas";
import { HttpStatus, jsonCreated, jsonError, jsonResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { checkWorldOwnership, handleInstance, handleInstances, handleTransfer, } from "./handlers";
export const StoryItemInstanceListResponse = ListResponse(StoryItemResponse,);
export const StoryItemInstanceByItemListResponse = ListResponse(StoryItemResponse,);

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
        404: ErrorResponse,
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
        200: StoryItemInstanceListResponse,
        401: ErrorResponse,
        404: ErrorResponse,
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
        200: StoryItemInstanceByItemListResponse,
        401: ErrorResponse,
        404: ErrorResponse,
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
      return handleTransfer(
        database,
        worldId,
        instanceId,
        userId,
        userRole,
        ctx.body as Record<string, unknown>,
      );
    }, {
      params: t.Object({ worldId: Id, instanceId: Id, },),
      response: {
        200: StoryItemResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Transfer item instance",
        description: "Transfer an item instance between locations or actors.",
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
      return handleInstance(database, worldId, instanceId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, instanceId: Id, },),
      response: {
        204: t.Void(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Destroy item instance",
        description: "Destroy an item instance from the world.",
        tags: ["Story Items",],
      },
    },);
}
