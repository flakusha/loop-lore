// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Transfer helper for the Actor Items Service.
 *
 * Moves `quantity` of an item from one actor to another as a single unit:
 * source deduction + target grant are atomic. Deducts from the source row
 * and stacks onto (or creates) the target row, all inside a transaction.
 */
import type { InsertObject, Kysely, Transaction, } from "kysely";
import { triggerItemOutfitChange, } from "../../characters/services/wardrobe/item-trigger";
import { EquipState, ItemCategory, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { stackHeadroom, } from "../../story/items/placement";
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

interface SourceRow {
  id: string;
  quantity: number;
  name: string;
  description: string | null;
  item_type: ItemCategory;
  value: number;
  weight: number | null;
  tags: string | null;
  metadata: string | null;
  sort_order: number;
  item_id: string | null;
  durability: number;
  max_durability: number;
}

/**
 * Insert values for one destination `actor_items` row, shared by the merge
 * fallback and the overflow rows so the two paths cannot drift.
 */
function transferRowValues(
  source: SourceRow,
  toActorId: string,
  quantity: number,
): InsertObject<DB, "actor_items"> {
  return {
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
    durability: source.durability,
    max_durability: source.max_durability,
    sort_order: source.sort_order,
    equipped: EquipState.Unequipped,
  };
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
        "item_id",
        "durability",
        "max_durability",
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
      .select(["id", "quantity", "value", "weight", "tags", "metadata", "durability", "max_durability",],)
      .where("actor_id", "=", toActorId,)
      .where("name", "=", source.name,)
      .where("item_type", "=", source.item_type,)
      .execute();

    const existing = candidates.find((c,) =>
      c.value === source.value && c.weight === source.weight &&
      c.tags === source.tags && c.metadata === source.metadata &&
      c.durability === source.durability && c.max_durability === source.max_durability
    );

    // The destination row only absorbs up to the linked definition cap
    // (`items.max_stack`; null/<= 0 = unlimited; `unique` never merges).
    // A row without an `items` link has no cap and behaves as before.
    const definition = source.item_id
      ? await txDb.selectFrom("items",).select(["stackable", "max_stack",],).where(
        "id",
        "=",
        source.item_id,
      ).executeTakeFirst()
      : undefined;

    const maxStack = definition?.max_stack ?? 0;
    const stackable = definition?.stackable;

    let toPlace = quantity;
    if (existing) {
      const headroom = stackHeadroom(existing.quantity, maxStack, stackable,);
      const merged = Math.min(toPlace, headroom,);
      if (merged > 0) {
        await txDb
          .updateTable("actor_items",)
          .set((eb,) => ({ quantity: eb("quantity", "+", merged,), }))
          .where("id", "=", existing.id,)
          .execute();

        toPlace -= merged;
      }
    }

    // Overflow lands in additional rows of at most `max_stack` each.
    while (toPlace > 0) {
      const rowQty = maxStack > 0 ? Math.min(toPlace, maxStack,) : toPlace;
      await txDb
        .insertInto("actor_items",)
        .values(transferRowValues(source, toActorId, rowQty,),)
        .execute();

      toPlace -= rowQty;
    }

    return { ok: true, transferred: quantity, };
  };

  if (trx) { return run(trx,); }
  return db.transaction().execute(run,);
}
