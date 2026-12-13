// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Trade offer lifecycle — create, accept, cancel, list.
 *
 * Uses `crafting_orders` with `trade_type = "trade"` and a sentinel `recipe_id`.
 */
import { sql, } from "kysely";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { jsonParseOr, jsonStringifyOr, uid, } from "../../utils";
import { isExpired, markOfferExpired, } from "./counter";
import type { TradeLine, TradeResult, } from "./types";

/** Sentinel recipe_id for trade offers (crafting_orders.recipe_id is NOT NULL). */
export const TRADE_RECIPE_SENTINEL = "__trade_offer__";

/**
 * Ensure the sentinel recipe exists for trade offers.
 * The crafting_orders table has a FK on recipe_id → crafting_recipes.id,
 * so we need a real row to reference for trade offers.
 *
 * BUG-trade-offer-accept-and-sentinel-creation-are-check-then-act-: the
 * check-then-insert lost races between concurrent createOffer calls with an
 * unhandled UNIQUE constraint. The two inserts now run in one transaction
 * with ON CONFLICT DO NOTHING, so a loser of the race is a no-op instead of
 * a crash; the pre-SELECT stays as the common-case fast path.
 * @param db
 * @param worldId
 * @returns {Promise<void>}
 */
export async function ensureTradeSentinel(
  db: Kysely<DB>,
  worldId: string,
): Promise<void> {
  const existing = await db.selectFrom("crafting_recipes",)
    .select("id",)
    .where("id", "=", TRADE_RECIPE_SENTINEL,)
    .executeTakeFirst();

  if (existing) { return; }

  const now = new Date().toISOString();

  await db.transaction().execute(async (trx,) => {
    // Sentinel item (FK: crafting_recipes.output_item_id → items.id).
    await trx.insertInto("items",).values({
      id: TRADE_RECIPE_SENTINEL,
      world_id: worldId,
      name: "__trade_offer__",
      category: "misc",
      description: "Sentinel item for trade offers — do not delete",
      created_at: now,
      updated_at: now,
    },).onConflict((oc,) => oc.doNothing()).execute();

    // Sentinel recipe (FK: crafting_orders.recipe_id → crafting_recipes.id).
    await trx.insertInto("crafting_recipes",).values({
      id: TRADE_RECIPE_SENTINEL,
      world_id: worldId,
      name: "__trade_offer__",
      description: "Sentinel recipe for trade offers — do not delete",
      discipline: "smithing",
      tier: 0,
      level_required: 0,
      output_item_id: TRADE_RECIPE_SENTINEL,
      output_quantity: 0,
      crafting_time_seconds: 0,
      base_success_chance: 0,
      base_quality_min: 0,
      base_quality_max: 0,
      perfect_threshold: 0,
      discovered_by_default: 0,
      tags: "[]",
      created_at: now,
      updated_at: now,
    },).onConflict((oc,) => oc.doNothing()).execute();
  },);
}

/**
 * Create a pending trade offer. The offerer proposes to buy items from
 * a counterparty for a price. Returns the offer ID.
 * @param db
 * @param opts
 * @param opts.worldId
 * @param opts.buyerActorId
 * @param opts.sellerActorId
 * @param opts.buyerItems
 * @param opts.price
 * @param opts.deadline
 * @returns {Promise<string>}
 */
export async function createOffer(
  db: Kysely<DB>,
  opts: {
    worldId: string;
    buyerActorId: string;
    sellerActorId: string;
    buyerItems: TradeLine[];
    price: number;
    deadline?: string;
  },
): Promise<string> {
  await ensureTradeSentinel(db, opts.worldId,);

  const id = uid();
  const now = new Date().toISOString();
  await db.insertInto("crafting_orders",).values({
    id,
    world_id: opts.worldId,
    requester_actor_id: opts.buyerActorId,
    crafter_actor_id: opts.sellerActorId,
    recipe_id: TRADE_RECIPE_SENTINEL,
    quantity: 1,
    offered_payment: opts.price,
    offered_materials: jsonStringifyOr(opts.buyerItems, "[]",),
    requested_materials: "[]",
    status: "pending",
    trade_type: "trade",
    deadline: opts.deadline ?? null,
    created_at: now,
    updated_at: now,
  },).execute();

  return id;
}

/**
 * Atomically claim a trade offer for acceptance and return the offer row for
 * the caller to execute the trade with. Only the seller (crafter_actor_id) can
 * accept a `pending` offer; only the buyer can accept a `countered` offer.
 *
 * BUG-trade-offer-accept-and-sentinel-creation-are-check-then-act-: the
 * status/deadline/permission checks used to run against a plain SELECT, so
 * two concurrent accepts both passed the window and both executed
 * tradeCore — double debit, double transfer. The claim is now a conditional
 * UPDATE (`WHERE id = ? AND status = <status as read>`): exactly one racer
 * gets the row, the loser receives `{ success: false }` and the lifecycle
 * caller never dispatches tradeCore for it.
 * @param db
 * @param offerId
 * @param acceptorActorId
 * @param worldId - optional route world; rejects offers from another world
 * @returns {Promise<TradeResult | { offer: { world_id: string; requester_actor_id: string; crafter_actor_id: string | null; offered_payment: number; offered_materials: string; requested_materials: string; }; buyerItems: TradeLine[]; sellerItems: TradeLine[]; }>}
 */
export async function loadOfferForAccept(
  db: Kysely<DB>,
  offerId: string,
  acceptorActorId: string,
  worldId?: string,
): Promise<
  | TradeResult
  | {
    offer: {
      world_id: string;
      requester_actor_id: string;
      crafter_actor_id: string | null;
      offered_payment: number;
      offered_materials: string;
      requested_materials: string;
    };
    buyerItems: TradeLine[];
    sellerItems: TradeLine[];
  }
> {
  const offer = await db.selectFrom("crafting_orders",)
    .where("id", "=", offerId,)
    .selectAll()
    .executeTakeFirst();

  if (!offer) { return { success: false, reason: "offer not found", }; }
  if (worldId && offer.world_id !== worldId) {
    return { success: false, reason: "offer not found", };
  }

  if (offer.status === "pending" || offer.status === "countered") {
    if (isExpired(offer.deadline,)) {
      await markOfferExpired(db, offerId,);
      return { success: false, reason: "offer expired", };
    }
  } else {
    return { success: false, reason: `offer is ${offer.status}`, };
  }

  if (offer.status === "pending" && offer.crafter_actor_id !== acceptorActorId) {
    return { success: false, reason: "only the seller can accept", };
  }

  if (offer.status === "countered" && offer.requester_actor_id !== acceptorActorId) {
    return { success: false, reason: "only the buyer can accept a countered offer", };
  }

  // Atomic claim: flip open → accepted only while the row still carries the
  // status we validated against. Zero affected rows = another accept won the
  // race; the caller must not run tradeCore. Raw SQL + numAffectedRows per
  // the repo's CAS pattern (src/db/optimistic-locking.ts) — the Kysely query
  // builder's UpdateResult does not surface affected rows on this driver.
  const claim = await sql`
    update ${sql.table("crafting_orders",)}
    set status = ${"accepted"}, updated_at = ${new Date().toISOString()}
    where ${sql.ref("id",)} = ${offerId} and ${sql.ref("status",)} = ${offer.status}
  `.execute(db,);

  if (Number(claim.numAffectedRows,) === 0) {
    return { success: false, reason: "offer no longer open (another accept won the race)", };
  }

  const buyerItems: TradeLine[] = jsonParseOr(offer.offered_materials, [] as TradeLine[],);
  const sellerItems: TradeLine[] = jsonParseOr(offer.requested_materials, [] as TradeLine[],);
  return { offer, buyerItems, sellerItems, };
}

/**
 * Mark an offer as accepted or failed.
 * @param db
 * @param offerId
 * @param success
 * @returns {Promise<void>}
 */
export async function markOfferStatus(
  db: Kysely<DB>,
  offerId: string,
  success: boolean,
): Promise<void> {
  await db.updateTable("crafting_orders",)
    .set({ status: success ? "accepted" : "failed", updated_at: new Date().toISOString(), },)
    .where("id", "=", offerId,)
    .execute();
}

/**
 * Cancel a pending trade offer. Only the offer creator (requester_actor_id) can cancel.
 * @param db
 * @param offerId
 * @param cancellerActorId
 * @param worldId - optional route world; rejects offers from another world
 * @returns {Promise<{ success: boolean; reason?: string | undefined; }>}
 */
export async function cancelOffer(
  db: Kysely<DB>,
  offerId: string,
  cancellerActorId: string,
  worldId?: string,
): Promise<{ success: boolean; reason?: string }> {
  const offer = await db.selectFrom("crafting_orders",)
    .select(["id", "status", "requester_actor_id", "world_id",],)
    .where("id", "=", offerId,)
    .executeTakeFirst();

  if (!offer) { return { success: false, reason: "offer not found", }; }
  if (worldId && offer.world_id !== worldId) {
    return { success: false, reason: "offer not found", };
  }

  if (offer.status !== "pending" && offer.status !== "countered") {
    return { success: false, reason: `offer is ${offer.status}`, };
  }

  if (offer.requester_actor_id !== cancellerActorId) {
    return { success: false, reason: "only the offer creator can cancel", };
  }

  // Atomic cancel: flip open → cancelled only while the row is still open.
  // Zero affected rows = an accept claimed the offer after our status read;
  // the unconditional UPDATE used to overwrite the accepted row. Raw SQL +
  // numAffectedRows per the loadOfferForAccept CAS pattern above.
  const claim = await sql`
    update ${sql.table("crafting_orders",)}
    set status = ${"cancelled"}, updated_at = ${new Date().toISOString()}
    where ${sql.ref("id",)} = ${offerId} and ${sql.ref("status",)} in (${"pending"}, ${"countered"})
  `.execute(db,);

  if (Number(claim.numAffectedRows,) === 0) {
    return { success: false, reason: "offer no longer open", };
  }

  return { success: true, };
}
