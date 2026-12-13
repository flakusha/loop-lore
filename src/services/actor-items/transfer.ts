// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Transfer helper for the Actor Items Service.
 *
 * Moves `quantity` of an item from one actor to another as a single unit:
 * source deduction + target grant are atomic. Deducts from the source row
 * and stacks onto (or creates) the target row, all inside a transaction.
 */
import type { Kysely, Transaction, } from "kysely";
import { triggerItemOutfitChange, } from "../../characters/services/wardrobe/item-trigger";
import { EquipState, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import {
  InsufficientQuantityError,
  InvalidQuantityError,
  ItemNotFoundError,
  SelfTransferError,
} from "./errors";

/** Transfer success — denials throw the tagged errors in `./errors`. */
export interface TransferResult {
  ok: true;
  transferred: number;
}

/**
 * Move `quantity` of an item between actors, atomically.
 * @param db
 * @param fromActorId
 * @param toActorId
 * @param itemId
 * @param quantity
 * @param trx
 * @returns {Promise<TransferResult>}
 * @throws {SelfTransferError} source and destination are the same actor
 * @throws {InvalidQuantityError} `quantity` is not a positive integer
 */
export async function transferItems(
  db: Kysely<DB>,
  fromActorId: string,
  toActorId: string,
  itemId: string,
  quantity: number,
  trx?: Transaction<DB>,
): Promise<TransferResult> {
  if (fromActorId === toActorId) { throw new SelfTransferError(); }
  if (!Number.isInteger(quantity,) || quantity <= 0) { throw new InvalidQuantityError(); }

  const run = async (txDb: Kysely<DB>,): Promise<TransferResult> => {
    const source = await txDb
      .selectFrom("actor_items",)
      .select([
        "id",
        "quantity",
        "name",
        "description",
        "item_type",
        "value",
        "weight",
        "tags",
        "metadata",
        "sort_order",
      ],)
      .where("actor_id", "=", fromActorId,)
      .where("id", "=", itemId,)
      .executeTakeFirst();

    if (!source) { throw new ItemNotFoundError(itemId,); }
    if (source.quantity < quantity) { throw new InsufficientQuantityError(source.quantity,); }

    const remaining = source.quantity - quantity;
    if (remaining === 0) {
      await triggerItemOutfitChange(txDb, fromActorId, itemId,);
      await txDb.deleteFrom("actor_items",).where("id", "=", itemId,).execute();
    } else {
      await txDb
        .updateTable("actor_items",)
        .set({ quantity: remaining, },)
        .where("id", "=", itemId,)
        .execute();
    }

    // Stack only onto a truly identical target (name/type plus the copied
    // fields) — merging heterogenous stacks would silently drop the
    // source value/weight/tags/metadata (BH3-07). JS equality so NULLs match.
    const candidates = await txDb
      .selectFrom("actor_items",)
      .select(["id", "value", "weight", "tags", "metadata",],)
      .where("actor_id", "=", toActorId,)
      .where("name", "=", source.name,)
      .where("item_type", "=", source.item_type,)
      .execute();

    const existing = candidates.find((c,) =>
      c.value === source.value && c.weight === source.weight &&
      c.tags === source.tags && c.metadata === source.metadata
    );

    if (existing) {
      await txDb
        .updateTable("actor_items",)
        .set((eb,) => ({ quantity: eb("quantity", "+", quantity,), }))
        .where("id", "=", existing.id,)
        .execute();
    } else {
      await txDb
        .insertInto("actor_items",)
        .values({
          id: crypto.randomUUID(),
          actor_id: toActorId,
          name: source.name,
          description: source.description,
          item_type: source.item_type,
          quantity,
          value: source.value,
          weight: source.weight,
          tags: source.tags,
          metadata: source.metadata,
          sort_order: source.sort_order,
          equipped: EquipState.Unequipped,
        },)
        .execute();
    }

    return { ok: true, transferred: quantity, };
  };

  if (trx) { return run(trx,); }
  return db.transaction().execute(run,);
}
