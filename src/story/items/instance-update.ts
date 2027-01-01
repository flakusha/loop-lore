// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World item instance update.
 *
 * Editable fields only: quantity, visibility, durability. Identity and
 * ownership (item, location, owner actor) go through transfer instead.
 */
import { type Kysely, type Selectable, type Transaction, type UpdateObject, } from "kysely";
import { ItemVisibility, } from "../../db/enums";
import type { DB, WorldItems, } from "../../db/schema";
import type { ItemState, } from "./types";
import { InvalidInstanceUpdateError, ItemWorldMismatchError, } from "./types";

/**
 * Editable patch for an existing world item instance. Identity and ownership
 * (item, location, owner actor) are deliberately absent - use transfer for those.
 */
export interface InstanceUpdatePatch {
  quantity?: number;
  visibility?: ItemVisibility;
  currentDurability?: number;
}

/**
 * Update an existing instance in place. Requires worldId to prevent cross-world IDOR.
 *
 * Honours the definition's stack rules (quantity capped by max_stack) and the
 * 016 durability invariant: stackable/consumable instances carry NULL durability,
 * durable instances mirror is_active with current > 0. Definition-level fields
 * (rarity, value, category) are never touched.
 *
 * @param state
 * @param worldItemId
 * @param worldId
 * @param patch
 * @param trx
 * @throws {InvalidInstanceUpdateError} when the patch is empty or violates a stack/durability invariant
 * @throws {ItemWorldMismatchError} when the instance or its definition is not in worldId
 * @returns {Promise<Selectable<WorldItems>>} the updated instance row
 */
export async function updateInstance(
  state: ItemState,
  worldItemId: string,
  worldId: string,
  patch: InstanceUpdatePatch,
  trx?: Kysely<DB> | Transaction<DB>,
): Promise<Selectable<WorldItems>> {
  const db = trx ?? state.db;

  if (
    patch.quantity === undefined && patch.visibility === undefined &&
    patch.currentDurability === undefined
  ) {
    throw new InvalidInstanceUpdateError("empty update: nothing to change",);
  }

  const source = await db
    .selectFrom("world_items",)
    .selectAll()
    .where("id", "=", worldItemId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!source) { throw new ItemWorldMismatchError(worldItemId, worldId,); }

  const definition = await db
    .selectFrom("items",)
    .selectAll()
    .where("id", "=", source.item_id,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!definition) { throw new ItemWorldMismatchError(source.item_id, worldId,); }

  const updates: UpdateObject<DB, "world_items"> = {};

  if (patch.quantity !== undefined) {
    const maxStack = Math.max(1, definition.max_stack,);
    if (!Number.isInteger(patch.quantity,) || patch.quantity <= 0) {
      throw new InvalidInstanceUpdateError("quantity must be a positive integer",);
    }

    if (patch.quantity > maxStack) {
      throw new InvalidInstanceUpdateError(`quantity exceeds the definition max_stack (${maxStack})`,);
    }

    updates.quantity = patch.quantity;
  }

  if (patch.visibility !== undefined) {
    if (!Object.values(ItemVisibility,).includes(patch.visibility,)) {
      throw new InvalidInstanceUpdateError(
        `visibility must be one of: ${Object.values(ItemVisibility,).join(", ",)}`,
      );
    }

    updates.visibility = patch.visibility;
  }

  if (patch.currentDurability !== undefined) {
    if (source.max_durability === null) {
      throw new InvalidInstanceUpdateError("durability applies only to durable instances",);
    }

    const durability = patch.currentDurability;
    if (!Number.isInteger(durability,) || durability < 0 || durability > source.max_durability) {
      throw new InvalidInstanceUpdateError(
        `currentDurability must be an integer between 0 and ${source.max_durability}`,
      );
    }

    updates.current_durability = durability;
    updates.is_active = durability === 0 ? 0 : 1;
  }

  await db
    .updateTable("world_items",)
    .set(updates,)
    .where("id", "=", worldItemId,)
    .where("world_id", "=", worldId,)
    .execute();

  const updated = await db
    .selectFrom("world_items",)
    .selectAll()
    .where("id", "=", worldItemId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!updated) { throw new ItemWorldMismatchError(worldItemId, worldId,); }
  return updated;
}
