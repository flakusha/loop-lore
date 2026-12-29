// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bestiary catalog CRUD routes over `src/rpg/catalog-entries`:
 *
 *   GET    /api/rpg/worlds/:worldId/bestiary-catalog
 *   GET    /api/rpg/worlds/:worldId/bestiary-catalog/:entryId
 *   POST   /api/rpg/worlds/:worldId/bestiary-catalog
 *   PUT    /api/rpg/worlds/:worldId/bestiary-catalog/:entryId
 *   DELETE /api/rpg/worlds/:worldId/bestiary-catalog/:entryId
 *   GET    /api/rpg/worlds/:worldId/locations/:locationId/population
 *
 * Reads are any authenticated user (the catalog is a public reference).
 * Writes are gated with `requireWorldOwner`, mirroring the existing
 * bestiary-admin CRUD routes (owner or `world.edit_any` role) — no separate
 * `admin.system` permission is needed for these world-scoped mutations.
 */
import { Elysia, } from "elysia";
import { LocationWorldMismatchError, } from "../../rpg/bestiary";
import {
  createCatalogEntry,
  deleteCatalogEntry,
  getCatalogEntry,
  getLocationPopulation,
  InvalidCatalogEntryError,
  listCatalogEntries,
  updateCatalogEntry,
} from "../../rpg/catalog-entries";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import {
  badRequestResponse,
  internalError,
  jsonResponse,
  notFoundResponse,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireWorldOwner, } from "../worlds/access";
import {
  catalogEntryBody,
  catalogEntryParams,
  catalogEntryPatchBody,
  catalogLocationParams,
  catalogWorldParams,
} from "./catalog-schemas";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

const errorResponses = {
  200: SuccessResponse,
  400: ErrorResponse,
  401: ErrorResponse,
  403: ErrorResponse,
  404: ErrorResponse,
  422: ErrorResponse,
};

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns the bestiary catalog CRUD plugin
 */
export function catalogRoutes({ database, }: HandlerOpts, prefix = "/api",): Elysia {
  const R = `${prefix}/rpg/worlds/:worldId/bestiary-catalog`;

  /**
   * @param worldId
   * @returns a 404 Response when the world does not exist, else null.
   */
  async function denyUnknownWorld(worldId: string,): Promise<Response | null> {
    const world = await database.selectFrom("worlds",).select("id",)
      .where("id", "=", worldId,).executeTakeFirst();

    return world ? null : notFoundResponse("World",);
  }

  return new Elysia({ name: "rpg-bestiary-catalog", },)
    // ── List catalog entries ───────────────────────────────
    .get(`${R}`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const denied = await denyUnknownWorld(ctx.params.worldId,);
      if (denied) { return denied; }
      try {
        return jsonResponse(await listCatalogEntries({ db: database, worldId: ctx.params.worldId, },),);
      } catch (error) {
        return internalError(log(), "Failed to list catalog entries", error,);
      }
    }, {
      params: catalogWorldParams,
      response: errorResponses,
      detail: {
        summary: "List bestiary catalog entries",
        description: "List a world's species catalog entries.",
        tags: ["RPG", "Bestiary",],
      },
    },)
    // ── Create a catalog entry ─────────────────────────────
    .post(`${R}`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const denied = await requireWorldOwner(database, ctx.params.worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }
      try {
        const entry = await createCatalogEntry({
          db: database,
          worldId: ctx.params.worldId,
          now: new Date(),
          entry: ctx.body as never,
        },);

        return jsonResponse(entry,);
      } catch (error) {
        if (error instanceof InvalidCatalogEntryError) { return badRequestResponse(error.message,); }
        return internalError(log(), "Failed to create catalog entry", error,);
      }
    }, {
      params: catalogWorldParams,
      body: catalogEntryBody,
      response: errorResponses,
      detail: {
        summary: "Create a catalog entry",
        description: "Add a species entry scoped to a world.",
        tags: ["RPG", "Bestiary",],
      },
    },)
    // ── Get one catalog entry ──────────────────────────────
    .get(`${R}/:entryId`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const denied = await denyUnknownWorld(ctx.params.worldId,);
      if (denied) { return denied; }
      try {
        const entry = await getCatalogEntry({
          db: database,
          worldId: ctx.params.worldId,
          entryId: ctx.params.entryId,
        },);

        if (!entry) { return notFoundResponse("Catalog entry",); }
        return jsonResponse(entry,);
      } catch (error) {
        return internalError(log(), "Failed to get catalog entry", error,);
      }
    }, {
      params: catalogEntryParams,
      response: errorResponses,
      detail: {
        summary: "Get a catalog entry",
        description: "Fetch one world-scoped species entry.",
        tags: ["RPG", "Bestiary",],
      },
    },)
    // ── Update a catalog entry ─────────────────────────────
    .put(`${R}/:entryId`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const denied = await requireWorldOwner(database, ctx.params.worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }
      try {
        const updated = await updateCatalogEntry({
          db: database,
          worldId: ctx.params.worldId,
          entryId: ctx.params.entryId,
          patch: ctx.body as never,
          now: new Date(),
        },);

        if (!updated) { return notFoundResponse("Catalog entry",); }
        return jsonResponse(updated,);
      } catch (error) {
        if (error instanceof InvalidCatalogEntryError) { return badRequestResponse(error.message,); }
        return internalError(log(), "Failed to update catalog entry", error,);
      }
    }, {
      params: catalogEntryParams,
      body: catalogEntryPatchBody,
      response: errorResponses,
      detail: {
        summary: "Update a catalog entry",
        description: "Update editable fields of a world-scoped species entry.",
        tags: ["RPG", "Bestiary",],
      },
    },)
    // ── Delete a catalog entry ─────────────────────────────
    .delete(`${R}/:entryId`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const denied = await requireWorldOwner(database, ctx.params.worldId, userId, requestAuth(ctx,).userRole,);
      if (denied) { return denied; }
      try {
        const deleted = await deleteCatalogEntry({
          db: database,
          worldId: ctx.params.worldId,
          entryId: ctx.params.entryId,
        },);

        if (!deleted) { return notFoundResponse("Catalog entry",); }
        return jsonResponse({ deleted: true, },);
      } catch (error) {
        return internalError(log(), "Failed to delete catalog entry", error,);
      }
    }, {
      params: catalogEntryParams,
      response: errorResponses,
      detail: {
        summary: "Delete a catalog entry",
        description: "Delete a world-scoped species entry; population rows cascade.",
        tags: ["RPG", "Bestiary",],
      },
    },)
    // ── Per-location population (read-only) ────────────────
    .get(`${prefix}/rpg/worlds/:worldId/locations/:locationId/population`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const denied = await denyUnknownWorld(ctx.params.worldId,);
      if (denied) { return denied; }
      try {
        const population = await getLocationPopulation({
          db: database,
          worldId: ctx.params.worldId,
          locationId: ctx.params.locationId,
        },);

        return jsonResponse({ entries: population, count: population.length, },);
      } catch (error) {
        if (error instanceof LocationWorldMismatchError) { return notFoundResponse("Location",); }
        return internalError(log(), "Failed to get location population", error,);
      }
    }, {
      params: catalogLocationParams,
      response: errorResponses,
      detail: {
        summary: "Get location population",
        description: "List the species a location currently stocks, with counts.",
        tags: ["RPG", "Bestiary",],
      },
    },);
}
