// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Trade counter-offers, expiry, and offer queries.
 *
 * Negotiation layer over the `crafting_orders`-backed offers in `./offers`.
 */
import { type Kysely, sql, } from "kysely";
import type { DB, } from "../../db/schema";
import { jsonParseOr, jsonStringifyOr, } from "../../utils";
import { toDate, } from "../../utils/date";
import type { TradeLine, } from "./types";

/**
 * True when a deadline timestamp is set and already past.
 * @param deadline
 * @returns {boolean}
 */
export function isExpired(deadline: string | null,): boolean {
  if (!deadline) { return false; }
  return toDate(deadline,).getTime() < Date.now();
}

/**
 * Mark an offer expired (deadline passed without acceptance).
 * @param db
 * @param offerId
 * @returns {Promise<void>}
 */
export async function markOfferExpired(
  db: Kysely<DB>,
  offerId: string,
): Promise<void> {
  // Only expire while still open — an accept claimed between the caller's
  // isExpired read and here must not be overwritten (BH3-01).
  await sql`
    update ${sql.table("crafting_orders",)}
    set status = ${"expired"}, updated_at = ${new Date().toISOString()}
    where ${sql.ref("id",)} = ${offerId} and ${sql.ref("status",)} in (${"pending"}, ${"countered"})
  `.execute(db,);
}

/**
 * Counter a pending trade offer with revised terms. Either participant may
 * counter while the offer is open: the seller's counter moves the offer to
 * `countered` (awaiting the buyer); the buyer's amendment returns it to
 * `pending` (awaiting the seller). Only the party whose turn it is not may
 * accept — see loadOfferForAccept.
 * @param db
 * @param opts
 * @param opts.offerId
 * @param opts.counterActorId
 * @param opts.worldId - optional route world; rejects offers from another world
 * @param opts.buyerItems
 * @param opts.sellerItems
 * @param opts.price
 * @returns {Promise<{ success: boolean; reason?: string | undefined; }>}
 */
export async function counterOffer(
  db: Kysely<DB>,
  opts: {
    offerId: string;
    counterActorId: string;
    worldId?: string;
    buyerItems?: TradeLine[];
    sellerItems?: TradeLine[];
    price?: number;
  },
): Promise<{ success: boolean; reason?: string }> {
  const offer = await db.selectFrom("crafting_orders",)
    .select([
      "id",
      "status",
      "world_id",
      "requester_actor_id",
      "crafter_actor_id",
      "offered_payment",
      "offered_materials",
      "requested_materials",
      "deadline",
    ],)
    .where("id", "=", opts.offerId,)
    .executeTakeFirst();

  if (!offer) { return { success: false, reason: "offer not found", }; }
  if (opts.worldId && offer.world_id !== opts.worldId) {
    return { success: false, reason: "offer not found", };
  }

  if (offer.status !== "pending" && offer.status !== "countered") {
    return { success: false, reason: `offer is ${offer.status}`, };
  }

  if (isExpired(offer.deadline,)) {
    await markOfferExpired(db, opts.offerId,);
    return { success: false, reason: "offer expired", };
  }

  const isSeller = offer.crafter_actor_id === opts.counterActorId;
  const isBuyer = offer.requester_actor_id === opts.counterActorId;
  if (!isSeller && !isBuyer) {
    return { success: false, reason: "only participants can counter", };
  }

  const offeredMaterials = opts.buyerItems !== undefined
    ? jsonStringifyOr(opts.buyerItems, "[]",)
    : offer.offered_materials;

  const requestedMaterials = opts.sellerItems !== undefined
    ? jsonStringifyOr(opts.sellerItems, "[]",)
    : offer.requested_materials;

  const offeredPayment = opts.price ?? offer.offered_payment;
  if (
    offeredMaterials === offer.offered_materials &&
    requestedMaterials === offer.requested_materials &&
    offeredPayment === offer.offered_payment
  ) {
    return { success: false, reason: "no changes proposed", };
  }

  // Atomic counter: rewrite terms only while still open. Zero rows = an
  // accept won the race after our status read; never resurrect it (BH3-01).
  const claim = await sql`
    update ${sql.table("crafting_orders",)}
    set offered_materials = ${offeredMaterials}, requested_materials = ${requestedMaterials},
      offered_payment = ${offeredPayment}, status = ${isSeller ? "countered" : "pending"},
      updated_at = ${new Date().toISOString()}
    where ${sql.ref("id",)} = ${opts.offerId} and ${sql.ref("status",)} in (${"pending"}, ${"countered"})
  `.execute(db,);

  if (Number(claim.numAffectedRows,) === 0) {
    return { success: false, reason: "offer no longer open", };
  }

  return { success: true, };
}

/**
 * List pending trade offers for an actor (as buyer or seller).
 * @param db
 * @param worldId
 * @param actorId
 * @returns {Promise<{ id: string; buyerActorId: string; sellerActorId: string | null; price: number; items: TradeLine[]; sellerItems: TradeLine[]; status: string; deadline: string | null; createdAt: string; }[]>}
 */
export async function listOffers(
  db: Kysely<DB>,
  worldId: string,
  actorId: string,
): Promise<{
  id: string;
  buyerActorId: string;
  sellerActorId: string | null;
  price: number;
  items: TradeLine[];
  sellerItems: TradeLine[];
  status: string;
  deadline: string | null;
  createdAt: string;
}[]> {
  await db.updateTable("crafting_orders",)
    .set({ status: "expired", updated_at: new Date().toISOString(), },)
    .where("world_id", "=", worldId,)
    .where("trade_type", "=", "trade",)
    .where("status", "in", ["pending", "countered",],)
    .where("deadline", "is not", null,)
    .where("deadline", "<", new Date().toISOString(),)
    .execute();

  const rows = await db.selectFrom("crafting_orders",)
    .where("world_id", "=", worldId,)
    .where("trade_type", "=", "trade",)
    .where((eb,) =>
      eb.or([
        eb("requester_actor_id", "=", actorId,),
        eb("crafter_actor_id", "=", actorId,),
      ],)
    )
    .orderBy("created_at", "desc",)
    .selectAll()
    .execute();

  return Array.from(rows, (r,) => ({
    id: r.id,
    buyerActorId: r.requester_actor_id,
    sellerActorId: r.crafter_actor_id,
    price: r.offered_payment,
    items: jsonParseOr(r.offered_materials, [] as TradeLine[],),
    sellerItems: jsonParseOr(r.requested_materials, [] as TradeLine[],),
    status: r.status,
    deadline: r.deadline,
    createdAt: r.created_at,
  }),);
}
