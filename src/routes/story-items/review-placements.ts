// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pending-placement review surface (075): the world owner's queue for
 * assistant place_item / give_item requests. Same auth shape as the
 * definition queue in review.ts: non-owners get 404 on the list, 403 on
 * resolve; unknown ids and foreign worlds both 404.
 *
 * - GET  /api/worlds/:worldId/item-placement-requests/pending
 * - POST /api/worlds/:worldId/item-placement-requests/:id/approve
 * - POST /api/worlds/:worldId/item-placement-requests/:id/reject
 *
 * Approving creates the instance(s) and marks approved in ONE transaction;
 * approving an already-approved request is a no-op (matches the definition
 * approve route's already-live no-op). A request already resolved the other
 * way is a 409 conflict, as is a request gone stale (definition deleted or
 * back to review, location gone, give target no longer a chat participant) —
 * staleness never creates an instance.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  approvePlacementRequest,
  listPendingPlacementRequests,
  rejectPlacementRequest,
} from "../../story/items/placement-requests";
import type { ItemState, } from "../../story/items/types";
import { can, } from "../../users/permissions";
import {
  ErrorResponse,
  Id,
  StoryItemPlacementListResponse,
  StoryItemPlacementResolveResponse,
} from "../../validation/schemas";
import { HttpStatus, type HttpStatusCode, jsonError, jsonResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";

/** Non-owner guard shared with review.ts: 404 on list, 403 on resolve. */
async function requireOwner(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
  forbiddenStatus: HttpStatusCode,
): Promise<Response | { ownerId: string }> {
  const world = await database
    .selectFrom("worlds",)
    .select("owner_id",)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  if (!world) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

  const isOwner = world.owner_id === userId;
  if (!isOwner && !can(userRole, "world.edit_any",)) {
    return jsonError({
      message: forbiddenStatus === HttpStatus.Forbidden ? "Forbidden" : "World not found",
      status: forbiddenStatus,
    },);
  }

  return { ownerId: world.owner_id, };
}

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia}
 */
export function storyItemPlacementRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-items-placement-review", },)
    .get(`${prefix}/worlds/:worldId/item-placement-requests/pending`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;

      const guard = await requireOwner(database, worldId, userId, userRole, HttpStatus.NotFound,);
      if (guard instanceof Response) { return guard; }

      const data = await listPendingPlacementRequests({ db: database, } as ItemState, worldId,);
      return jsonResponse({ data, total: data.length, },);
    }, {
      params: t.Object({ worldId: Id, },),
      response: {
        200: StoryItemPlacementListResponse,
        404: ErrorResponse,
      },
      detail: { summary: "List pending item placement requests (world owner)", tags: ["Story Items",], },
    },)
    .post(`${prefix}/worlds/:worldId/item-placement-requests/:id/approve`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, id, } = ctx.params;

      const guard = await requireOwner(database, worldId, userId, userRole, HttpStatus.Forbidden,);
      if (guard instanceof Response) { return guard; }

      const result = await approvePlacementRequest({ db: database, } as ItemState, worldId, id,);
      if (!result) {
        return jsonError({ message: "Placement request not found", status: HttpStatus.NotFound, },);
      }

      if (result.outcome === "conflict_resolved") {
        return jsonError({ message: "Placement request was already rejected", status: HttpStatus.Conflict, },);
      }

      if (result.outcome === "stale") {
        return jsonError({
          message: "Placement request can no longer be approved: " + result.reason,
          status: HttpStatus.Conflict,
        },);
      }

      return jsonResponse(
        result.outcome === "approved"
          ? { ok: true, id: result.requestId, instance_id: result.instanceId, }
          : { ok: true, id: result.requestId, },
      );
    }, {
      params: t.Object({ worldId: Id, id: Id, },),
      response: {
        200: StoryItemPlacementResolveResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
      },
      detail: { summary: "Approve a pending item placement request (world owner)", tags: ["Story Items",], },
    },)
    .post(`${prefix}/worlds/:worldId/item-placement-requests/:id/reject`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, id, } = ctx.params;

      const guard = await requireOwner(database, worldId, userId, userRole, HttpStatus.Forbidden,);
      if (guard instanceof Response) { return guard; }

      const result = await rejectPlacementRequest({ db: database, } as ItemState, worldId, id,);
      if (!result) {
        return jsonError({ message: "Placement request not found", status: HttpStatus.NotFound, },);
      }

      if (result.outcome === "conflict_resolved") {
        return jsonError({ message: "Placement request was already approved", status: HttpStatus.Conflict, },);
      }

      return jsonResponse({ ok: true, id: result.requestId, },);
    }, {
      params: t.Object({ worldId: Id, id: Id, },),
      response: {
        200: StoryItemPlacementResolveResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
      },
      detail: { summary: "Reject a pending item placement request (world owner)", tags: ["Story Items",], },
    },);
}
