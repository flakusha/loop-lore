// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TOCTOU regression tests for the trade offer service
 * (BUG-trade-offer-accept-and-sentinel-creation-are-check-then-act-):
 *
 * 1. ensureTradeSentinel must tolerate two concurrent createOffer calls —
 *    check-then-insert with bare INSERTs lost the race with an unhandled
 *    UNIQUE constraint.
 * 2. loadOfferForAccept must ATOMICALLY claim the offer — two concurrent
 *    accepts both passed the stale status check and double-executed
 *    tradeCore.
 * 3. cancelOffer must claim the same way (BH2-01) — a cancel that read a
 *    pending row before the accept claim used to overwrite the accepted
 *    row with cancelled.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertCraftingOrders, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { counterOffer, markOfferExpired, } from "./counter";
import { cancelOffer, ensureTradeSentinel, loadOfferForAccept, TRADE_RECIPE_SENTINEL, } from "./offers";

let db: Kysely<DB>;
let worldId: string;
let buyerId: string;
let sellerId: string;

beforeAll(async () => {
  ({ db, } = await createTestDb());

  const userId = uid();
  await insertUsers(db, `u-${userId}`, "Owner", {
    id: userId as never,
    role: "solo" as never,
    status: "active" as never,
    settings: "{}" as never,
  },);

  worldId = uid();
  await insertWorlds(db, userId, "Trade Race Test World", { id: worldId as never, },);

  buyerId = uid();
  sellerId = uid();
  await insertActors(db, "Buyer", {
    id: buyerId as never,
    actor_type: "character" as never,
    user_id: userId,
    owner_id: userId,
    agent_type: "ai" as never,
    settings: "{}" as never,
  },);

  await insertActors(db, "Seller", {
    id: sellerId as never,
    actor_type: "character" as never,
    user_id: userId,
    owner_id: userId,
    agent_type: "ai" as never,
    settings: "{}" as never,
  },);
},);

afterAll(async () => {
  await db.destroy();
},);

/** Insert a pending trade offer and return its id. */
async function insertTradeOffer(status: string,): Promise<string> {
  const now = new Date().toISOString();
  return insertCraftingOrders(db, worldId, buyerId, TRADE_RECIPE_SENTINEL, now, now, {
    crafter_actor_id: sellerId,
    offered_payment: 10,
    offered_materials: "[]",
    requested_materials: "[]",
    status,
    trade_type: "trade",
    deadline: null,
  },);
}

describe("ensureTradeSentinel races", () => {
  test("two concurrent first-creation calls both succeed, one row each", async () => {
    await expect(
      Promise.all([ensureTradeSentinel(db, worldId,), ensureTradeSentinel(db, worldId,),],),
    ).resolves.toBeDefined();

    const recipes = await db.selectFrom("crafting_recipes",)
      .select("id",)
      .where("id", "=", TRADE_RECIPE_SENTINEL,)
      .execute();

    expect(recipes.length,).toBe(1,);
  });

  test("a later call after creation is a no-op", async () => {
    await expect(ensureTradeSentinel(db, worldId,),).resolves.toBeUndefined();
  });
});

describe("loadOfferForAccept claim races", () => {
  test("two racing accepts: exactly one claims the offer", async () => {
    const offerId = await insertTradeOffer("pending",);

    const [a, b,] = await Promise.all([
      loadOfferForAccept(db, offerId, sellerId,),
      loadOfferForAccept(db, offerId, sellerId,),
    ],);

    const wins = [a, b,].filter((r,) => !("success" in r && r.success === false));
    const losses = [a, b,].filter((r,) => "success" in r && r.success === false);
    expect(wins.length,).toBe(1,);
    expect(losses.length,).toBe(1,);
    expect((losses[0] as { success: boolean; reason: string }).reason,).toContain("no longer open",);

    const row = await db.selectFrom("crafting_orders",)
      .select("status",)
      .where("id", "=", offerId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("accepted",);
  });

  test("a sequential second accept is refused", async () => {
    const offerId = await insertTradeOffer("pending",);

    const first = await loadOfferForAccept(db, offerId, sellerId,);
    expect("success" in first && first.success === false,).toBe(false,);

    const second = await loadOfferForAccept(db, offerId, sellerId,);
    expect("success" in second && second.success === false,).toBe(true,);
  });

  test("permission failure leaves the offer claimable", async () => {
    const offerId = await insertTradeOffer("pending",);

    const res = await loadOfferForAccept(db, offerId, buyerId,);
    expect((res as { success: boolean; reason: string }).reason,).toBe("only the seller can accept",);

    const row = await db.selectFrom("crafting_orders",)
      .select("status",)
      .where("id", "=", offerId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("pending",);
  });

  test("a countered offer is claimable only by the buyer", async () => {
    const offerId = await insertTradeOffer("countered",);

    const res = await loadOfferForAccept(db, offerId, buyerId,);
    expect("success" in res && res.success === false,).toBe(false,);

    const row = await db.selectFrom("crafting_orders",)
      .select("status",)
      .where("id", "=", offerId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("accepted",);
  });
});

describe("cancelOffer claim races (BH2-01)", () => {
  test("cancel after the accept claim is refused and the row stays accepted", async () => {
    const offerId = await insertTradeOffer("pending",);

    const claimed = await loadOfferForAccept(db, offerId, sellerId,);
    expect("success" in claimed && claimed.success === false,).toBe(false,);

    const res = await cancelOffer(db, offerId, buyerId,);
    expect(res.success,).toBe(false,);

    const row = await db.selectFrom("crafting_orders",)
      .select("status",)
      .where("id", "=", offerId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("accepted",);
  });

  test("concurrent accept vs cancel: exactly one wins and the row matches the winner", async () => {
    for (let i = 0; i < 5; i++) {
      const offerId = await insertTradeOffer("pending",);

      const [acceptRes, cancelRes,] = await Promise.all([
        loadOfferForAccept(db, offerId, sellerId,),
        cancelOffer(db, offerId, buyerId,),
      ],);

      const acceptWon = !("success" in acceptRes && acceptRes.success === false);
      const cancelWon = cancelRes.success === true;
      expect(acceptWon !== cancelWon,).toBe(true,);

      const row = await db.selectFrom("crafting_orders",)
        .select("status",)
        .where("id", "=", offerId,)
        .executeTakeFirst();

      expect(row?.status,).toBe(acceptWon ? "accepted" : "cancelled",);
    }
  });

  test("a pending offer still cancels", async () => {
    const offerId = await insertTradeOffer("pending",);

    const res = await cancelOffer(db, offerId, buyerId,);
    expect(res.success,).toBe(true,);

    const row = await db.selectFrom("crafting_orders",)
      .select("status",)
      .where("id", "=", offerId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("cancelled",);
  });
});

describe("counterOffer / markOfferExpired claim races (BH3-01)", () => {
  async function statusAndPayment(offerId: string,) {
    return db.selectFrom("crafting_orders",)
      .select(["status", "offered_payment",],)
      .where("id", "=", offerId,)
      .executeTakeFirst();
  }

  test("concurrent accept vs counter: exactly one wins, row matches winner", async () => {
    for (let i = 0; i < 5; i++) {
      const offerId = await insertTradeOffer("pending",);
      const [acceptRes, counterRes,] = await Promise.all([
        loadOfferForAccept(db, offerId, sellerId,),
        counterOffer(db, { offerId, counterActorId: sellerId, price: 99, },),
      ],);

      const acceptWon = !("success" in acceptRes && acceptRes.success === false);
      expect(acceptWon !== counterRes.success,).toBe(true,);
      const row = await statusAndPayment(offerId,);
      if (acceptWon) {
        expect(row?.status,).toBe("accepted",);
        expect(row?.offered_payment,).toBe(10,);
      } else {
        expect(row?.status,).toBe("countered",);
        expect(row?.offered_payment,).toBe(99,);
      }
    }
  });

  test("counter after the accept claim is refused and terms stay put", async () => {
    const offerId = await insertTradeOffer("pending",);
    const claimed = await loadOfferForAccept(db, offerId, sellerId,);
    expect("success" in claimed && claimed.success === false,).toBe(false,);
    const res = await counterOffer(db, { offerId, counterActorId: sellerId, price: 99, },);
    expect(res.success,).toBe(false,);
    const row = await statusAndPayment(offerId,);
    expect(row?.status,).toBe("accepted",);
    expect(row?.offered_payment,).toBe(10,);
  });

  test("expire after the accept claim is a no-op; expire on pending still expires", async () => {
    const claimedId = await insertTradeOffer("pending",);
    await loadOfferForAccept(db, claimedId, sellerId,);
    await markOfferExpired(db, claimedId,);
    expect((await statusAndPayment(claimedId,))?.status,).toBe("accepted",);

    const pendingId = await insertTradeOffer("pending",);
    await markOfferExpired(db, pendingId,);
    expect((await statusAndPayment(pendingId,))?.status,).toBe("expired",);
  });
});
