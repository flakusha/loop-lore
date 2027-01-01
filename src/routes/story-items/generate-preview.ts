// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { ItemCategory, ItemRarity, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { generateItemDefinitions, ItemGenerationError, } from "../../story/items/generate";
import {
  ErrorResponse,
  GenerateStoryItemBody,
  GenerateStoryItemsPreviewResponse,
  Id,
} from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { checkWorldOwnership, } from "./handlers";

/**
 * Preview item definitions generated from the template set without persisting.
 * Mirrors the persist route's authZ (non-owners and missing worlds are 404) and
 * reads the world name only so world-restricted templates resolve identically.
 * @param database
 * @param worldId
 * @param userId
 * @param userRole
 * @param body
 * @returns 200 with the deterministic preview items, or an error response
 */
export async function handleGenerateItemsPreview(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
  body?: Record<string, unknown>,
) {
  if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

  if (
    body?.category !== undefined &&
    !(Object.values(ItemCategory,) as readonly string[]).includes(body.category as string,)
  ) {
    return jsonError({ message: `Invalid category: ${String(body.category,)}`, status: HttpStatus.BadRequest, },);
  }

  if (
    body?.rarity !== undefined && !(Object.values(ItemRarity,) as readonly string[]).includes(body.rarity as string,)
  ) {
    return jsonError({ message: `Invalid rarity: ${String(body.rarity,)}`, status: HttpStatus.BadRequest, },);
  }

  const category = body?.category as ItemCategory | undefined;
  const rarity = body?.rarity as ItemRarity | undefined;

  // The persist path passes the world's display name (`generateAndPersistItems`),
  // which world-restricted templates depend on; read the same column, no write.
  const world = await database
    .selectFrom("worlds",)
    .select(["name",],)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  try {
    const generated = generateItemDefinitions({
      worldId,
      worldName: world?.name,
      templateId: typeof body?.templateId === "string" ? body.templateId : undefined,
      category,
      rarity,
      seed: typeof body?.seed === "string" ? body.seed : undefined,
      count: typeof body?.count === "number" ? body.count : undefined,
    },);

    const names = [...new Set(generated.map((definition,) => definition.name),),];
    const existingRows = names.length === 0 ? [] : await database
      .selectFrom("items",)
      .select(["name", "category",],)
      .where("world_id", "=", worldId,)
      .where("name", "in", names,)
      .execute();

    const existingKeys = new Set(existingRows.map((row,) => `${row.category}\u0000${row.name}`),);

    const items = generated.map((definition,) => ({
      world_id: definition.worldId,
      name: definition.name,
      category: definition.category,
      rarity: definition.rarity,
      value: definition.value,
      weight: definition.weight,
      name_conflict: existingKeys.has(`${definition.category}\u0000${definition.name}`,),
    }));

    return jsonResponse({ items, },);
  } catch (error) {
    if (error instanceof ItemGenerationError) {
      return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
    }

    throw error;
  }
}

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia}
 */
export function storyItemGeneratePreviewRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-items-generate-preview", },)
    .post(`${prefix}/worlds/:worldId/items/generate-preview`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;
      return handleGenerateItemsPreview(
        database,
        worldId,
        userId,
        userRole,
        ctx.body as Record<string, unknown>,
      );
    }, {
      params: t.Object({ worldId: Id, },),
      body: GenerateStoryItemBody,
      response: {
        200: GenerateStoryItemsPreviewResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Preview generated item definitions",
        description:
          "Procedurally generate world-scoped item definitions from the built-in template set without persisting them. Deterministic when a seed is supplied; the same seed and body persisted via POST .../items/generate create the matching definitions. Items whose name already exists in the world for the same category are flagged with name_conflict=true; persisting a conflicting item renames it with a numeric suffix.",
        tags: ["Story Items",],
      },
    },);
}
