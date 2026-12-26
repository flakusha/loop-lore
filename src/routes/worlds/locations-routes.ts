// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 270

import { Elysia, t, } from "elysia";
import { withTransaction, } from "../../db/transaction";
import { ErrorResponse, } from "../../validation/schemas";
import { extractAuth, jsonResponse, routeSpec, } from "../http-utils";
import { requireWorldOwner, } from "./access";
import { moveLocationOrError, } from "./location-tree-move";
import {
  handleCreateLocation,
  handleGetLocation,
  handleListLocations,
  handleUpdateLocation,
} from "./locations";
import { handleDeleteLocation, } from "./locations-delete";
import { handleMoveLocation, } from "./locations-move";
import type { HandleOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function locationRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "worlds-locations", },)
    .get(
      `${prefix}/worlds/:worldId/locations`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const page = Number(ctx.query?.page,) || 1;
        const pageSize = Number(ctx.query?.pageSize,) || 20;
        const q = typeof ctx.query?.q === "string" ? ctx.query.q : undefined;
        return handleListLocations(database, ctx.params.worldId as string, page, pageSize, userId, userRole, q,);
      },
      {
        ...routeSpec({
          response: {
            200: t.Object({
              data: t.Array(t.Any(),),
              pagination: t.Object({
                page: t.Number(),
                pageSize: t.Number(),
                total: t.Number(),
                totalPages: t.Number(),
              },),
            },),
          },
          summary: "List locations",
          description: "List locations in a world. Optional q filters by name substring (case-insensitive).",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/locations`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        return handleCreateLocation(
          database,
          ctx.params.worldId as string,
          ctx.body as Record<string, unknown>,
          userId,
          userRole,
        );
      },
      {
        ...routeSpec({
          response: {
            201: t.Object({ id: t.String(), },),
            400: ErrorResponse,
            403: ErrorResponse,
            500: ErrorResponse,
          },
          summary: "Create location",
          description: "Create a new location in a world.",
          tags: ["Worlds",],
        },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/locations/:locId`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        return handleGetLocation(
          database,
          ctx.params.worldId as string,
          ctx.params.locId as string,
          userId,
          userRole,
        );
      },
      {
        ...routeSpec({
          response: { 200: t.Any(), },
          summary: "Get location",
          description: "Get a location by ID.",
          tags: ["Worlds",],
        },),
      },
    )
    .put(
      `${prefix}/worlds/:worldId/locations/:locId`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        return handleUpdateLocation(
          database,
          ctx.params.worldId as string,
          ctx.params.locId as string,
          ctx.body as Record<string, unknown>,
          userId,
          userRole,
        );
      },
      {
        ...routeSpec({
          response: { 200: t.Object({ ok: t.Boolean(), },), 400: ErrorResponse, 403: ErrorResponse, },
          summary: "Update location",
          description: "Update a location's properties.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/locations/:locId/move`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        return handleMoveLocation(
          database,
          ctx.params.worldId as string,
          ctx.params.locId as string,
          (ctx.body as { newParentId?: string | null }).newParentId ?? null,
          userId,
          userRole,
        );
      },
      {
        body: t.Object({ newParentId: t.Union([t.String(), t.Null(),],), },),
        ...routeSpec({
          response: {
            200: t.Object({ ok: t.Boolean(), },),
            400: ErrorResponse,
            403: ErrorResponse,
            422: ErrorResponse,
          },
          summary: "Move location",
          description:
            "Move a location (and its subtree) under a new parent. Rejects self-parents, cycles and cross-world parents with 400.",
          tags: ["Worlds",],
        },),
      },
    )
    .delete(
      `${prefix}/worlds/:worldId/locations/:locId`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        return handleDeleteLocation(
          database,
          ctx.params.worldId as string,
          ctx.params.locId as string,
          userId,
          userRole,
        );
      },
      {
        ...routeSpec({
          response: { 204: t.Void(), 403: ErrorResponse, },
          summary: "Delete location",
          description: "Delete a location from a world.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/locations/batch/delete`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId as string, userId, userRole,);
        if (worldErr) { return worldErr; }
        const ids = (ctx.body as { ids: string[] }).ids;
        const succeeded: string[] = [];
        const failed: { id: string; reason: string }[] = [];
        for (const id of ids) {
          try {
            await withTransaction(database, async (trx,) => {
              await trx.updateTable("chats",).set({ current_location_id: null, },).where(
                "current_location_id",
                "=",
                id,
              ).execute();

              await trx.deleteFrom("location_states",).where("location_id", "=", id,).execute();

              const locResult = await trx.deleteFrom("locations",).where("id", "=", id,).where(
                "world_id",
                "=",
                ctx.params.worldId as string,
              ).executeTakeFirst();

              if (locResult.numDeletedRows === 0n) {
                throw new Error("not found",);
              }
            },);

            succeeded.push(id,);
          } catch (e) {
            failed.push({ id, reason: (e as Error).message, },);
          }
        }

        return jsonResponse({ ok: failed.length === 0, succeeded, failed, },);
      },
      {
        body: t.Object({ ids: t.Array(t.String(), { minItems: 1, maxItems: 200, },), },),
        ...routeSpec({
          response: {
            200: t.Object({
              ok: t.Boolean(),
              succeeded: t.Array(t.String(),),
              failed: t.Array(t.Object({ id: t.String(), reason: t.String(), },),),
            },),
            403: ErrorResponse,
            422: ErrorResponse,
          },
          summary: "Batch delete locations",
          description: "Batch delete locations by ID (max 200), reporting per-ID failures.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/locations/batch/reparent`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId as string, userId, userRole,);
        if (worldErr) { return worldErr; }
        const body = ctx.body as { ids: string[]; targetParentId: string | null };
        const ids = body.ids;
        const targetParentId = body.targetParentId ?? null;
        const succeeded: string[] = [];
        const failed: { id: string; reason: string }[] = [];
        for (const id of ids) {
          try {
            const err = await moveLocationOrError(database, ctx.params.worldId as string, id, targetParentId, [
              "not-found",
              "cross-world",
            ],);

            if (err) { failed.push({ id, reason: "move failed", },); }
            else { succeeded.push(id,); }
          } catch (e) {
            failed.push({ id, reason: (e as Error).message, },);
          }
        }

        return jsonResponse({ ok: failed.length === 0, succeeded, failed, },);
      },
      {
        body: t.Object({
          ids: t.Array(t.String(), { minItems: 1, maxItems: 200, },),
          targetParentId: t.Union([t.String(), t.Null(),],),
        },),
        ...routeSpec({
          response: {
            200: t.Object({
              ok: t.Boolean(),
              succeeded: t.Array(t.String(),),
              failed: t.Array(t.Object({ id: t.String(), reason: t.String(), },),),
            },),
            403: ErrorResponse,
            422: ErrorResponse,
          },
          summary: "Batch reparent locations",
          description: "Batch reparent locations to a new parent (or root), reporting per-ID failures.",
          tags: ["Worlds",],
        },),
      },
    );
}
