// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor Items Service
 *
 * Gameplay logic over `actor_items`: equip/unequip with slot-conflict and
 * requirement checks, weight capacity (from actor `settings.strength`),
 * and transfer between actors.
 *
 * Actor items are simple rows (no FK to `items` definitions) — their
 * category/rarity live inline on the row. Equip slot is derived from
 * `item_type` (ItemCategory): `weapon` → weapon slot, `armor` → body,
 * everything else → accessory.
 */
import type { Kysely, Transaction, } from "kysely";
import { triggerItemOutfitChange, } from "../characters/services/wardrobe/item-trigger";
import { EquipState, } from "../db/enums";
import type { DB, } from "../db/schema";
import { jsonParseOr, } from "../utils";
import {
  type CarryStatus,
  ENCUMBRANCE,
  type Encumbrance,
  type EquipResult,
  slotForCategory,
} from "./actor-items/equip";
import {
  AffordanceDeniedError,
  ItemNotEquipableError,
  ItemNotFoundError,
  SlotConflictError,
} from "./actor-items/errors";
import { transferItems, } from "./actor-items/transfer";
import type { TransferResult, } from "./actor-items/transfer";
import type { ActorCaps, ContextState, } from "./affordance/lookup";
export {
  ENCUMBRANCE,
  EQUIP_SLOTS,
  slotForCategory,
} from "./actor-items/equip";
export type {
  CarryStatus,
  Encumbrance,
  EquipResult,
  EquipSlot,
} from "./actor-items/equip";
/** */
export class ActorItemsService {
  private readonly db: Kysely<DB>;
  /**
   * @param db
   */
  constructor(db: Kysely<DB>,) {
    this.db = db;
  }

  // ── Capacity ────────────────────────────────────────────

  /**
   * Base carry weight: 50 lb + STR×10 (STR defaults to 10).
   * @param actorId
   */
  private async capacityFor(actorId: string,): Promise<number> {
    const actor = await this.db
      .selectFrom("actors",)
      .select("settings",)
      .where("id", "=", actorId,)
      .executeTakeFirst();

    const settings = jsonParseOr<{ strength?: number }>(actor?.settings ?? "{}", {},);
    const str = Math.max(1, Math.min(30, Number(settings.strength,) || 10,),);
    return 50 + str * 10;
  }

  /**
   * Sum of weight × quantity carried.
   * @param actorId
   * @returns the total weight carried across all stacks.
   */
  async getCarriedWeight(actorId: string,): Promise<number> {
    const rows = await this.db
      .selectFrom("actor_items",)
      .select(["weight", "quantity",],)
      .where("actor_id", "=", actorId,)
      .execute();

    let total = 0;
    for (const r of rows) {
      total += (r.weight ?? 0) * r.quantity;
    }

    return total;
  }

  /**
   * Current load vs capacity + encumbrance level.
   * @param actorId
   * @returns carried and capacity weight, the encumbrance level, and a canCarry check
   * @throws {unknown} rethrows the weight or capacity lookup failure rather than reporting an encumbrance it cannot compute
   */
  async getCarryStatus(actorId: string,): Promise<CarryStatus> {
    const [carriedResult, capacityResult,] = await Promise.allSettled([
      this.getCarriedWeight(actorId,),
      this.capacityFor(actorId,),
    ],);

    if (carriedResult.status === "rejected") { throw carriedResult.reason; }
    if (capacityResult.status === "rejected") { throw capacityResult.reason; }
    const carried = carriedResult.value;
    const capacity = capacityResult.value;
    const ratio = capacity > 0 ? carried / capacity : 1;
    const encumbrance: Encumbrance = ratio < 0.8
      ? ENCUMBRANCE.Light
      : (ratio <= 1
        ? ENCUMBRANCE.Medium
        : ENCUMBRANCE.Overloaded);

    const threshold = encumbrance === ENCUMBRANCE.Light ? Math.floor(capacity * 0.8,) : capacity;
    return {
      carried,
      capacity,
      encumbrance,
      canCarry: (additional,) => carried + additional <= threshold,
    };
  }

  // ── Equip / Unequip ─────────────────────────────────────

  /**
   * @param actorId
   * @param itemId
   * @returns the item row, or undefined when the actor does not hold it.
   */
  private async getItem(actorId: string, itemId: string,) {
    return this.db
      .selectFrom("actor_items",)
      .selectAll()
      .where("actor_id", "=", actorId,)
      .where("id", "=", itemId,)
      .executeTakeFirst();
  }

  /**
   * Equip an item, validating slot conflict. Dual-wield not supported.
   * @param actorId
   * @param itemId
   * @param opts - Optional affordance context (TASK-affordance-lookup-table).
   * @param opts.actorCaps
   * @param opts.context
   * @throws {ItemNotFoundError} the actor does not hold that item
   * @throws {ItemNotEquipableError} the item's category maps to no equipment slot
   * @throws {AffordanceDeniedError} the actor lacks the capability, or the context disallows equipping
   * @throws {SlotConflictError} another equipped item already occupies that slot
   * @returns the equipped item's ID
   */
  async equip(
    actorId: string,
    itemId: string,
    opts?: {
      actorCaps?: ActorCaps;
      context?: ContextState;
    },
  ): Promise<EquipResult> {
    const item = await this.getItem(actorId, itemId,);
    if (!item) { throw new ItemNotFoundError(itemId,); }

    const slot = slotForCategory(item.item_type,);
    if (!slot) { throw new ItemNotEquipableError(itemId,); }

    // Affordance lookup (TASK-affordance-lookup-table): thread a rich
    // denial into the tagged error when the actor lacks a capability or
    // the context disallows the action.
    if (opts?.actorCaps && opts?.context) {
      const { checkEquipAffordance, } = await import("./actor-items/affordance");
      const denial = await checkEquipAffordance(itemId, slot, opts.actorCaps, opts.context,);
      if (denial) { throw new AffordanceDeniedError(denial,); }
    }

    // Conflict-check + update inside one transaction, re-checked on the
    // tx snapshot: two concurrent equips for the same slot cannot both
    // observe "no conflict" (BH3-02). Slot = mapped EquipSlot, not raw
    // category: several categories share the "accessory" slot.
    await this.db.transaction().execute(async (txDb,) => {
      const fresh = await txDb
        .selectFrom("actor_items",)
        .selectAll()
        .where("actor_id", "=", actorId,)
        .where("id", "=", itemId,)
        .executeTakeFirst();

      if (!fresh) { throw new ItemNotFoundError(itemId,); }

      const equippedTypes = await txDb
        .selectFrom("actor_items",)
        .select("item_type",)
        .where("actor_id", "=", actorId,)
        .where("equipped", "=", EquipState.Equipped,)
        .where("id", "!=", itemId,)
        .execute();

      const conflict = equippedTypes.some(
        (row,) => slotForCategory(row.item_type,) === slot,
      );

      if (conflict) { throw new SlotConflictError(slot,); }

      const wasEquipped = fresh.equipped === EquipState.Equipped;
      await txDb
        .updateTable("actor_items",)
        .set({ equipped: EquipState.Equipped, },)
        .where("id", "=", itemId,)
        .execute();

      if (!wasEquipped) {
        await triggerItemOutfitChange(txDb, actorId, itemId,);
      }
    },);

    return { ok: true, itemId, };
  }

  /**
   * Unequip an item.
   * @param actorId
   * @param itemId
   * @returns the unequipped item's ID
   * @throws {ItemNotFoundError} the actor does not hold that item
   */
  async unequip(actorId: string, itemId: string,): Promise<EquipResult> {
    const item = await this.getItem(actorId, itemId,);
    if (!item) { throw new ItemNotFoundError(itemId,); }
    if (item.equipped === EquipState.Unequipped) {
      return { ok: true, itemId, };
    }

    await this.db
      .updateTable("actor_items",)
      .set({ equipped: EquipState.Unequipped, },)
      .where("id", "=", itemId,)
      .execute();

    await triggerItemOutfitChange(this.db, actorId, itemId,);

    return { ok: true, itemId, };
  }

  /**
   * List all equipped items.
   * @param actorId
   * @returns every row for that actor with `equipped` set.
   */
  async getEquipped(actorId: string,) {
    return this.db
      .selectFrom("actor_items",)
      .selectAll()
      .where("actor_id", "=", actorId,)
      .where("equipped", "=", EquipState.Equipped,)
      .execute();
  }

  // ── Transfer ────────────────────────────────────────────

  /**
   * Move `quantity` of an item from one actor to another.
   * Deducts from source; creates (or stacks onto) the target row.
   * Uses a transaction so source deduction + target grant are atomic.
   * @param fromActorId
   * @param toActorId
   * @param itemId
   * @param quantity
   * @param trx
   * @returns how many units moved, and the resulting stacks on both actors
   */
  transfer(
    fromActorId: string,
    toActorId: string,
    itemId: string,
    quantity: number,
    trx?: Transaction<DB>,
  ): Promise<TransferResult> {
    return transferItems(this.db, fromActorId, toActorId, itemId, quantity, trx,);
  }
}
