// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Insertable, Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { uid, } from "../../../utils.js";
import type {
  CreateWorldTraitInput,
  UpdateWorldTraitInput,
  WorldTraitRow,
} from "./types";

/**
 * Create a world trait
 * @param db
 * @param input
 * @returns {Promise<WorldTraitRow>}
 */
export async function createWorldTrait(
  db: Kysely<DB>,
  input: CreateWorldTraitInput,
): Promise<WorldTraitRow> {
  const id = uid();
  const now = new Date().toISOString();
  const trait = {
    id,
    actor_id: input.actor_id,
    world_id: input.world_id,
    trait_category: input.trait_category,
    trait_name: input.trait_name,
    trait_value: input.trait_value,
    created_at: now,
    updated_at: now,
  };

  await db
    .insertInto("character_world_traits",)
    // ponytail: the service enum is wider than the generated DB enum; the
    // column is plain text, so the insert is sound. Unify the enums to drop the cast.
    .values(trait as Insertable<DB["character_world_traits"]>,)
    .execute();

  return trait;
}

/**
 * Get all world traits for an actor in a world
 * @param db
 * @param actorId
 * @param worldId
 * @returns {Promise<WorldTraitRow[]>}
 */
export async function getWorldTraits(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
): Promise<WorldTraitRow[]> {
  return db
    .selectFrom("character_world_traits",)
    .selectAll()
    .where("actor_id", "=", actorId,)
    .where("world_id", "=", worldId,)
    .orderBy("trait_category", "asc",)
    .execute() as Promise<WorldTraitRow[]>;
}

/**
 * Update a world trait
 * @param db
 * @param id
 * @param input
 * @returns {Promise<WorldTraitRow | undefined>}
 */
export async function updateWorldTrait(
  db: Kysely<DB>,
  id: string,
  input: UpdateWorldTraitInput,
): Promise<WorldTraitRow | undefined> {
  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (input.trait_category !== undefined) {
    updates.trait_category = input.trait_category;
  }

  if (input.trait_name !== undefined) { updates.trait_name = input.trait_name; }
  if (input.trait_value !== undefined) { updates.trait_value = input.trait_value; }

  const result = await db
    .updateTable("character_world_traits",)
    .set(updates,)
    .where("id", "=", id,)
    .executeTakeFirst();

  if (Number(result?.numUpdatedRows ?? 0,) === 0) { return undefined; }

  return db
    .selectFrom("character_world_traits",)
    .selectAll()
    .where("id", "=", id,)
    .executeTakeFirst() as Promise<WorldTraitRow | undefined>;
}

/**
 * Delete a world trait
 * @param db
 * @param id
 * @returns {Promise<boolean>}
 */
export async function deleteWorldTrait(db: Kysely<DB>, id: string,): Promise<boolean> {
  const result = await db
    .deleteFrom("character_world_traits",)
    .where("id", "=", id,)
    .executeTakeFirst();

  return Number(result?.numDeletedRows ?? 0,) > 0;
}
