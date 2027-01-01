// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { ItemCategory, ItemRarity, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import {
  generateAndPersistItems,
  ItemGenerationError,
  ItemTemplateNotFoundError,
  ItemTemplateWorldMismatchError,
} from "../../story/items/generate";
import { DuplicateItemDefinitionError, } from "../../story/items/types";
import {
  ErrorResponse,
  GenerateStoryItemBody,
  GenerateStoryItemsResponse,
  Id,
} from "../../validation/schemas";
import { conflictResponse, HttpStatus, jsonCreated, jsonError, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { checkWorldOwnership, } from "./handlers";

/**
 * Generate (and persist) item definitions in a world from the template set.
 * AuthZ mirrors the other story-items handlers: non-owners and missing
 * worlds both surface as 404, so existence is not leaked.
 * @param database
 * @param worldId
 * @param userId
 * @param userRole
 * @param body
 * @returns 201 with the created definitions, or an error response
 */
export async function handleGenerateItems(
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

  try {
    const generated = await generateAndPersistItems({ db: database, }, {
      worldId,
      templateId: typeof body?.templateId === "string" ? body.templateId : undefined,
      category,
      rarity,
      seed: typeof body?.seed === "string" ? body.seed : undefined,
      count: typeof body?.count === "number" ? body.count : undefined,
    },);

    // The persisted rows are fully determined by the definitions passed to
    // createDefinition (id, world_id, name, category, rarity, value, weight
    // are all inserted verbatim; no DB-generated defaults or triggers touch
    // these columns), so the per-id re-SELECT added nothing but latency.
    // Idempotent same-seed reruns also reuse the definition that produced the
    // row, so the fields match there too.
    const items = generated.map(({ id, definition, },) => ({
      id,
      world_id: definition.worldId,
      name: definition.name,
      category: definition.category,
      rarity: definition.rarity,
      value: definition.value,
      weight: definition.weight,
    }));

    return jsonCreated({ items, },);
  } catch (error) {
    if (error instanceof ItemTemplateNotFoundError) {
      return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
    }

    if (error instanceof ItemTemplateWorldMismatchError) {
      return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
    }

    if (error instanceof ItemGenerationError) {
      return jsonError({ message: error.message, status: HttpStatus.BadRequest, },);
    }

    if (error instanceof DuplicateItemDefinitionError) {
      return conflictResponse(`Item "${error.existingItemId}" already exists in this world`,);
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
export function storyItemGenerateRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-items-generate", },)
    .post(`${prefix}/worlds/:worldId/items/generate`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;
      return handleGenerateItems(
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
        201: GenerateStoryItemsResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Generate item definitions",
        description:
          "Procedurally generate world-scoped item definitions from the built-in template set. Deterministic when a seed is supplied; generated effects are clamped to the category power budget.",
        tags: ["Story Items",],
      },
    },);
}
