// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 310

import type { Kysely, } from "kysely";
import { ItemCategory, ItemRarity, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { DuplicateItemDefinitionError, ItemsService, } from "../../story/items";
import { parseItemEffects, } from "../../story/items/effects";
import { can, } from "../../users/permissions";
import { safeJsonStringify, } from "../../utils";
import { notFound, } from "../../validation/middleware";
import {
  conflictResponse,
  HttpStatus,
  jsonCreated,
  jsonError,
  jsonNoContent,
  jsonPaginated,
  jsonResponse,
} from "../http-utils";

/**
 * Validate a value against an enum's values. Returns the value if valid, fallback otherwise.
 * @param value
 * @param validValues
 * @param fallback
 * @returns the value when it is a member of the enum, otherwise the fallback
 */
export function enumOr<T extends string,>(value: unknown, validValues: readonly T[], fallback: T,): T {
  return typeof value === "string" && (validValues as readonly string[]).includes(value,)
    ? (value as T)
    : fallback;
}

export async function checkWorldOwnership(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
) {
  const worldCheck = await database
    .selectFrom("worlds",)
    .select(["owner_id",],)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  return !(!worldCheck || (!can(userRole, "admin.world",) && worldCheck.owner_id !== userId));
}

export async function handleInstances(
  database: Kysely<DB>,
  worldId: string,
  itemId: string,
  userId: string | null,
  userRole: string | null,
) {
  if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
    return jsonError({ message: "Item not found", status: HttpStatus.NotFound, },);
  }

  const instances = await database
    .selectFrom("world_items",)
    .selectAll()
    .where("world_id", "=", worldId,)
    .where("item_id", "=", itemId,)
    .execute();

  return jsonResponse(instances,);
}

export async function handleDefinition(
  database: Kysely<DB>,
  method: string,
  worldId: string,
  itemId: string,
  userId: string | null,
  userRole: string | null,
  body?: Record<string, unknown>,
) {
  if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
    return jsonError({ message: "Item not found", status: HttpStatus.NotFound, },);
  }

  const items = new ItemsService(database,);

  if (method === "GET") {
    const def = await items.getDefinition(itemId, worldId,);
    if (!def) { return notFound("Item not found",); }
    return jsonResponse(def,);
  }

  const updates: Record<string, unknown> = {};
  if (body?.name != null) { updates.name = body.name; }
  if (body?.description != null) { updates.description = body.description; }
  if (body?.category != null) { updates.category = body.category; }
  if (body?.rarity != null) { updates.rarity = body.rarity; }
  if (body?.value != null) { updates.value = body.value; }
  if (body?.weight != null) { updates.weight = body.weight; }
  if (body?.properties != null) {
    const properties = (body.properties as Record<string, unknown>) ?? {};
    if (properties.effects !== undefined) {
      try {
        parseItemEffects(properties.effects,);
      } catch (error) {
        return jsonError({
          message: error instanceof Error ? error.message : "Invalid properties.effects",
          status: HttpStatus.BadRequest,
        },);
      }
    }

    const r = safeJsonStringify(body.properties,);
    if (r.ok) { updates.properties = r.value; }
  }

  updates.updated_at = new Date().toISOString();
  await database
    .updateTable("items",)
    .set(updates,)
    .where("id", "=", itemId,)
    .where("world_id", "=", worldId,)
    .execute();

  const updated = await items.getDefinition(itemId, worldId,);
  if (!updated) { return notFound("Item not found",); }
  return jsonResponse(updated,);
}

export async function handleDeleteDefinition(
  database: Kysely<DB>,
  worldId: string,
  itemId: string,
  userId: string | null,
  userRole: string | null,
) {
  if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
    return jsonError({ message: "Item not found", status: HttpStatus.NotFound, },);
  }

  const deleted = await withTransaction(database, async (trx,) => {
    const existing = await trx.selectFrom("items",)
      .select("id",)
      .where("id", "=", itemId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    if (!existing) { return false; }

    await trx.deleteFrom("world_items",).where("item_id", "=", itemId,).where("world_id", "=", worldId,).execute();
    await trx.deleteFrom("items",).where("id", "=", itemId,).where("world_id", "=", worldId,).execute();
    return true;
  },);

  if (!deleted) {
    return jsonError({ message: "Item not found", status: HttpStatus.NotFound, },);
  }

  return jsonNoContent();
}

export async function handleDefinitions(
  database: Kysely<DB>,
  method: string,
  worldId: string,
  userId: string | null,
  userRole: string | null,
  page: number,
  pageSize: number,
  category?: string,
  body?: Record<string, unknown>,
) {
  if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

  const items = new ItemsService(database,);
  if (method === "GET") {
    const allDefs = await items.listDefinitions(
      worldId,
      category ? enumOr(category, Object.values(ItemCategory,), "other",) : undefined,
    );

    const total = allDefs.length;
    const paged = allDefs.slice((page - 1) * pageSize, page * pageSize,);
    return jsonPaginated({ data: paged, total, page, pageSize, },);
  }

  if (!body?.name) { return jsonError({ message: "name is required", status: HttpStatus.BadRequest, },); }
  const properties = (body.properties as Record<string, unknown>) ?? {};
  if (properties.effects !== undefined) {
    try {
      parseItemEffects(properties.effects,);
    } catch (error) {
      return jsonError({
        message: error instanceof Error ? error.message : "Invalid properties.effects",
        status: HttpStatus.BadRequest,
      },);
    }
  }

  let id: string;
  try {
    id = await items.createDefinition({
      worldId,
      name: body.name as string,
      description: (body.description as string) ?? "",
      category: enumOr(body.category, Object.values(ItemCategory,), "other",),
      rarity: enumOr(body.rarity, Object.values(ItemRarity,), "common",),
      stackable: (body.stackable as boolean) ?? false,
      maxStack: (body.maxStack as number) ?? 1,
      properties,
      value: (body.value as number) ?? 0,
      weight: (body.weight as number) ?? 0,
    },);
  } catch (error) {
    if (!(error instanceof DuplicateItemDefinitionError)) { throw error; }
    return conflictResponse(`Item "${body.name as string}" already exists in this world`,);
  }

  return jsonCreated({ id, },);
}

export async function handleTransfer(
  database: Kysely<DB>,
  worldId: string,
  instanceId: string,
  userId: string | null,
  userRole: string | null,
  body?: Record<string, unknown>,
) {
  if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
    return jsonError({ message: "Item instance not found", status: HttpStatus.NotFound, },);
  }

  const quantity = body?.quantity ?? 1;
  if (typeof quantity !== "number" || !Number.isInteger(quantity,) || quantity <= 0) {
    return jsonError({ message: "quantity must be a positive integer", status: HttpStatus.BadRequest, },);
  }

  const toLocationId = typeof body?.toLocationId === "string" ? body.toLocationId : undefined;
  const toActorId = typeof body?.toActorId === "string" ? body.toActorId : undefined;
  if (Boolean(toLocationId,) === Boolean(toActorId,)) {
    return jsonError({
      message: "exactly one of toLocationId or toActorId is required",
      status: HttpStatus.BadRequest,
    },);
  }

  const source = await database
    .selectFrom("world_items",)
    .select("item_id",)
    .where("id", "=", instanceId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!source) {
    return jsonError({ message: "Item instance not found", status: HttpStatus.NotFound, },);
  }

  const definition = await database
    .selectFrom("items",)
    .select("id",)
    .where("id", "=", source.item_id,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!definition) {
    return jsonError({ message: "Item not found", status: HttpStatus.NotFound, },);
  }

  if (toLocationId) {
    const location = await database
      .selectFrom("locations",)
      .select("id",)
      .where("id", "=", toLocationId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    if (!location) {
      return jsonError({ message: "Location not found", status: HttpStatus.NotFound, },);
    }
  }

  if (toActorId) {
    const actor = await database
      .selectFrom("actors",)
      .select("id",)
      .where("id", "=", toActorId,)
      .executeTakeFirst();

    if (!actor) {
      return jsonError({ message: "Actor not found", status: HttpStatus.NotFound, },);
    }
  }

  const items = new ItemsService(database,);
  const result = await items.transfer(instanceId, worldId, quantity, toLocationId, toActorId,);
  if (!result.success) {
    return conflictResponse("Item instance changed concurrently",);
  }

  return jsonResponse(result,);
}

export async function handleInstance(
  database: Kysely<DB>,
  worldId: string,
  instanceId: string,
  userId: string | null,
  userRole: string | null,
) {
  if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
    return jsonError({ message: "Item instance not found", status: HttpStatus.NotFound, },);
  }

  const items = new ItemsService(database,);
  const destroyed = await items.destroy(instanceId, worldId,);
  if (!destroyed) {
    return jsonError({ message: "Item instance not found", status: HttpStatus.NotFound, },);
  }

  return jsonNoContent();
}
