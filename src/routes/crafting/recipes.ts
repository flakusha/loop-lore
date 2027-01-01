// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Crafting Recipe Routes
 *
 * CRUD endpoints for crafting recipes and their material requirements,
 * backed by `RecipesService` (src/rpg/crafting):
 *   GET    /api/worlds/:worldId/recipes            — list (filter discipline/tier)
 *   POST   /api/worlds/:worldId/recipes            — create with materials
 *   GET    /api/worlds/:worldId/recipes/:recipeId  — get one with materials
 *   PUT    /api/worlds/:worldId/recipes/:recipeId  — update base properties
 *   DELETE /api/worlds/:worldId/recipes/:recipeId  — delete + cascade materials
 *   PUT    /api/worlds/:worldId/recipes/:recipeId/materials — replace materials
 *
 * All routes resolve world ownership via `worlds.owner_id`.
 */
import { Elysia, t, } from "elysia";
import type { Db, } from "../../db";
import type { CraftingStationType, } from "../../db/enums";
import { CraftingDiscipline, } from "../../db/enums";
import { RecipesService, } from "../../rpg/crafting";
import { ErrorResponse, Id, } from "../../validation/schemas";
import { badRequestResponse, jsonResponse, notFoundResponse, withUserAuth, } from "../http-utils";

import {
  listResponse,
  recipeBody,
  recipeMaterialSchema,
  recipeResponse,
  updateRecipeBody,
} from "./recipes-schemas";
import { resolveWorldOwner, } from "./station-defs";

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function craftingRecipeRoutes({ database, }: { database: Db }, prefix = "/api",): Elysia {
  const svc = () => new RecipesService(database,);
  return new Elysia({ name: "crafting-recipes", },)
    .get(`${prefix}/worlds/:worldId/recipes`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const denied = await resolveWorldOwner(database, ctx.params.worldId, userId,);
        if (denied) { return denied; }
        const { discipline, tier, limit, offset, } = ctx.query as Record<string, string | undefined>;
        const recipes = await svc().listRecipes(ctx.params.worldId, {
          discipline: discipline as CraftingDiscipline | undefined,
          tier: tier ? Number(tier,) : undefined,
        },);

        const rawOffset = Number(offset,);
        const safeOffset = Number.isFinite(rawOffset,) && rawOffset > 0 ? Math.floor(rawOffset,) : 0;
        const rawLimit = Number(limit,);
        const safeLimit = Number.isFinite(rawLimit,) && rawLimit > 0 ? Math.floor(rawLimit,) : 50;
        const page = recipes.slice(safeOffset, safeOffset + safeLimit,);
        return jsonResponse({ recipes: page, },);
      },), {
      params: t.Object({ worldId: Id, },),
      query: t.Object({
        discipline: t.Optional(t.Enum(CraftingDiscipline,),),
        tier: t.Optional(t.String(),),
        limit: t.Optional(t.String(),),
        offset: t.Optional(t.String(),),
      },),
      response: { 200: listResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, },
      detail: {
        summary: "List crafting recipes",
        description: "List recipes for a world, optionally filtered by discipline/tier.",
        tags: ["Crafting",],
      },
    },)
    .post(`${prefix}/worlds/:worldId/recipes`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const denied = await resolveWorldOwner(database, ctx.params.worldId, userId,);
        if (denied) { return denied; }
        const body = ctx.body as Record<string, unknown>;
        const id = await svc().createRecipe({
          worldId: ctx.params.worldId,
          name: body.name as string,
          description: body.description as string | undefined,
          discipline: body.discipline as CraftingDiscipline,
          tier: body.tier as number,
          levelRequired: body.levelRequired as number,
          outputItemId: body.outputItemId as string,
          outputQuantity: body.outputQuantity as number | undefined,
          craftingTimeSeconds: body.craftingTimeSeconds as number | undefined,
          baseSuccessChance: body.baseSuccessChance as number | undefined,
          baseQualityMin: body.baseQualityMin as number | undefined,
          baseQualityMax: body.baseQualityMax as number | undefined,
          perfectThreshold: body.perfectThreshold as number | undefined,
          stationTypeRequired: body.stationTypeRequired as CraftingStationType | undefined,
          discoveredByDefault: body.discoveredByDefault as boolean | undefined,
          tags: body.tags as string[] | undefined,
          materials: body.materials as never[] ?? [],
        },);

        return jsonResponse({ id, }, 201,);
      },), {
      params: t.Object({ worldId: Id, },),
      body: recipeBody,
      response: {
        201: t.Object({ id: Id, },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Create crafting recipe",
        description: "Create a recipe with its material requirements.",
        tags: ["Crafting",],
      },
    },)
    .get(`${prefix}/worlds/:worldId/recipes/:recipeId`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const denied = await resolveWorldOwner(database, ctx.params.worldId, userId,);
        if (denied) { return denied; }
        const recipe = await svc().getRecipe(ctx.params.recipeId, ctx.params.worldId,);
        if (!recipe) { return notFoundResponse("Recipe",); }
        return jsonResponse(recipe,);
      },), {
      params: t.Object({ worldId: Id, recipeId: Id, },),
      response: {
        200: recipeResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get crafting recipe",
        description: "Get a single recipe with its materials.",
        tags: ["Crafting",],
      },
    },)
    .put(`${prefix}/worlds/:worldId/recipes/:recipeId`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const denied = await resolveWorldOwner(database, ctx.params.worldId, userId,);
        if (denied) { return denied; }
        const body = ctx.body as Record<string, unknown>;
        const ok = await svc().updateRecipe(ctx.params.recipeId, body, ctx.params.worldId,);
        if (!ok) { return notFoundResponse("Recipe",); }
        return jsonResponse({ ok: true, },);
      },), {
      params: t.Object({ worldId: Id, recipeId: Id, },),
      body: updateRecipeBody,
      response: {
        200: t.Object({ ok: t.Boolean(), },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update crafting recipe",
        description: "Update a recipe's base properties.",
        tags: ["Crafting",],
      },
    },)
    .delete(`${prefix}/worlds/:worldId/recipes/:recipeId`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const denied = await resolveWorldOwner(database, ctx.params.worldId, userId,);
        if (denied) { return denied; }
        const ok = await svc().deleteRecipe(ctx.params.recipeId, ctx.params.worldId,);
        if (!ok) { return notFoundResponse("Recipe",); }
        return jsonResponse({ ok: true, },);
      },), {
      params: t.Object({ worldId: Id, recipeId: Id, },),
      response: {
        200: t.Object({ ok: t.Boolean(), },),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Delete crafting recipe",
        description: "Delete a recipe and its materials.",
        tags: ["Crafting",],
      },
    },)
    .put(`${prefix}/worlds/:worldId/recipes/:recipeId/materials`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const denied = await resolveWorldOwner(database, ctx.params.worldId, userId,);
        if (denied) { return denied; }
        const body = ctx.body as { materials: never[] };
        if (!Array.isArray(body.materials,)) { return badRequestResponse("materials must be an array",); }
        const ok = await svc().replaceMaterials(ctx.params.recipeId, body.materials, ctx.params.worldId,);
        if (!ok) { return notFoundResponse("Recipe",); }
        return jsonResponse({ ok: true, },);
      },), {
      params: t.Object({ worldId: Id, recipeId: Id, },),
      body: t.Object({ materials: t.Array(recipeMaterialSchema,), },),
      response: {
        200: t.Object({ ok: t.Boolean(), },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Replace recipe materials",
        description: "Replace all materials for a recipe.",
        tags: ["Crafting",],
      },
    },);
}
