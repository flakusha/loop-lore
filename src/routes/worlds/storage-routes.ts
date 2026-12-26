// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Persistent storage endpoints.
 *
 *   GET  /api/worlds/:worldId/storage?locationId=
 *   POST /api/worlds/:worldId/storage
 *   GET  /api/worlds/:worldId/storage/:storageId
 *   GET  /api/worlds/:worldId/storage/:storageId/contents
 *   POST /api/worlds/:worldId/storage/:storageId/deposit
 *   POST /api/worlds/:worldId/storage/:storageId/withdraw
 *
 * Creating a container is a world-owner act; USING one needs world access plus
 * the container's own rules, which `depositItem`/`withdrawItem`/
 * `readStorageContents` enforce internally — a route cannot bypass them by
 * writing the row itself, and none of them reads its actor from the request.
 *
 * IDENTITY: no endpoint here accepts an actor id from the client. The acting
 * actor comes from the session via `requireActingActor` (see
 * `./storage-route-support`), so world membership can never be confused with
 * being the owner.
 */
import { Elysia, t, } from "elysia";
import { getLocationItemView, } from "../../story/items/location-view";
import { ErrorResponse, } from "../../validation/schemas";
import {
  createStorage,
  depositItem,
  listStorages,
  readStorageContents,
  StorageError,
  storageUsage,
  withdrawItem,
} from "../../worlds/storage";
import { extractAuth, jsonCreated, jsonError, jsonResponse, routeDetail, routeNotFoundError, } from "../http-utils";
import { requireWorldAccess, requireWorldOwner, } from "./access";
import {
  requireActingActor,
  respond,
  StorageContentBody,
  storageStatus,
  StorageSummary,
  StorageUsageBody,
  TransferBody,
} from "./storage-route-support";
import type { HandleOpts, } from "./types";

/** A loose (world_items) row as exposed by the additive `locationItems` field. */
const LooseLocationItemBody = t.Object({
  world_item_id: t.String(),
  item_id: t.String(),
  quantity: t.Number(),
  visibility: t.String(),
  location_id: t.Union([t.String(), t.Null(),],),
  owner_actor_id: t.Union([t.String(), t.Null(),],),
  world_id: t.String(),
  instance_properties: t.String(),
  current_durability: t.Union([t.Number(), t.Null(),],),
  max_durability: t.Union([t.Number(), t.Null(),],),
  is_active: t.Number(),
  name: t.String(),
  description: t.Union([t.String(), t.Null(),],),
  category: t.String(),
  rarity: t.String(),
  properties: t.String(),
  value: t.Number(),
  weight: t.Number(),
},);

export function storageRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "worlds-storage", },)
    .get(
      `${prefix}/worlds/:worldId/storage`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        const list = await listStorages(database, ctx.params.worldId, ctx.query.locationId,);

        // ADDITIVE: with ?locationId= the response also carries the loose
        // (world_items) view of that location, from the shared read-side
        // union in src/story/items/location-view.ts. Absent without the
        // query param; existing `data` shape unchanged.
        const locationItems = ctx.query.locationId === undefined
          ? undefined
          : (await getLocationItemView(database, ctx.params.worldId, ctx.query.locationId,)).loose;

        return jsonResponse(locationItems === undefined ? { data: list, } : { data: list, locationItems, },);
      },
      {
        query: t.Object({ locationId: t.Optional(t.String(),), },),
        response: {
          200: t.Object({
            data: t.Array(StorageSummary,),
            locationItems: t.Optional(t.Array(LooseLocationItemBody,),),
          },),
          ...routeNotFoundError(),
          422: ErrorResponse,
        },
        ...routeDetail({ summary: "List storage containers", tags: ["Worlds",], },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/storage`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        try {
          const created = await createStorage(database, {
            worldId: ctx.params.worldId,
            locationId: ctx.body.locationId as Parameters<typeof createStorage>[1]["locationId"],
            name: ctx.body.name,
            capacity: ctx.body.capacity,
            security: ctx.body.security,
            accessControl: ctx.body.accessControl,
          },);

          return jsonCreated({ id: created.id, },);
        } catch (error) {
          if (error instanceof StorageError) {
            return jsonError({ message: error.message, status: storageStatus(error.code,), },);
          }

          throw error;
        }
      },
      {
        body: t.Object({
          locationId: t.Optional(t.Union([t.String({ minLength: 1, },), t.Null(),],),),
          name: t.String({ minLength: 1, maxLength: 200, },),
          capacity: t.Integer({ minimum: 0, },),
          security: t.Optional(t.Integer({ minimum: 0, maximum: 100, },),),
          accessControl: t.Optional(t.Object({
            ownerActorId: t.Optional(t.String(),),
            allowedActorIds: t.Optional(t.Array(t.String(),),),
            requireSecurity: t.Optional(t.Integer({ minimum: 0, maximum: 100, },),),
          },),),
        },),
        response: {
          201: t.Object({ id: t.String(), },),
          400: ErrorResponse,
          403: ErrorResponse,
          ...routeNotFoundError(),
          422: ErrorResponse,
        },
        ...routeDetail({ summary: "Create a storage container", tags: ["Worlds",], },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/storage/:storageId`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        // The container is scoped to `:worldId` INSIDE the engine load, so a
        // foreign id is a 404 rather than that world's usage report.
        return await respond(() => storageUsage(database, ctx.params.worldId, ctx.params.storageId,));
      },
      {
        response: { 200: t.Object({ data: StorageUsageBody, },), ...routeNotFoundError(), },
        ...routeDetail({ summary: "Read a container's usage", tags: ["Worlds",], },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/storage/:storageId/contents`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        // Access-checked: an unguarded contents read hands every world member
        // every other member's private chest, bypassing the access model.
        const actor = await requireActingActor(database, ctx,);
        if (typeof actor !== "string") { return actor; }

        return await respond(() =>
          readStorageContents(database, {
            storageId: ctx.params.storageId,
            actorId: actor,
            worldId: ctx.params.worldId,
          },)
        );
      },
      {
        response: {
          200: t.Object({ data: t.Array(StorageContentBody,), },),
          400: ErrorResponse,
          403: ErrorResponse,
          ...routeNotFoundError(),
        },
        ...routeDetail({ summary: "List a container's contents", tags: ["Worlds",], },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/storage/:storageId/deposit`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        const actor = await requireActingActor(database, ctx,);
        if (typeof actor !== "string") { return actor; }

        return await respond(() =>
          depositItem(database, {
            storageId: ctx.params.storageId,
            itemId: ctx.body.itemId,
            quantity: ctx.body.quantity,
            actorId: actor,
            worldId: ctx.params.worldId,
          },)
        );
      },
      {
        body: TransferBody,
        response: {
          200: t.Object({ data: StorageUsageBody, },),
          400: ErrorResponse,
          403: ErrorResponse,
          ...routeNotFoundError(),
          409: ErrorResponse,
          422: ErrorResponse,
        },
        ...routeDetail({ summary: "Deposit items into a container", tags: ["Worlds",], },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/storage/:storageId/withdraw`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        const actor = await requireActingActor(database, ctx,);
        if (typeof actor !== "string") { return actor; }

        return await respond(() =>
          withdrawItem(database, {
            storageId: ctx.params.storageId,
            itemId: ctx.body.itemId,
            quantity: ctx.body.quantity,
            actorId: actor,
            worldId: ctx.params.worldId,
          },)
        );
      },
      {
        body: TransferBody,
        response: {
          200: t.Object({ data: StorageUsageBody, },),
          400: ErrorResponse,
          403: ErrorResponse,
          ...routeNotFoundError(),
          422: ErrorResponse,
        },
        ...routeDetail({ summary: "Withdraw items from a container", tags: ["Worlds",], },),
      },
    );
}
