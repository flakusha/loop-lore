/**
 * Trade Routes tests.
 *
 * Mounts trade routes behind a stub auth middleware over a real test DB:
 * balance read (auth-gated) and atomic execute endpoint.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { TradeService, } from "../services/trade";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertItems, insertUsers, insertWorldItems, insertWorlds, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { tradeRoutes, } from "./trade";

const mockDb = {} as any;

describe("tradeRoutes", () => {
  test("exports function", () => {
    expect(typeof tradeRoutes,).toBe("function",);
  });

  test("returns Elysia plugin", () => {
    const plugin = tradeRoutes({ database: mockDb, },);
    expect(plugin,).toBeDefined();
  });
});

describe("trade routes (auth-gated)", () => {
  let db: Kysely<DB>;
  let userId: string;
  let worldId: string;
  let buyer: string;
  let seller: string;
  let buyerItem: string;
  let sellerItem: string;
  let defA: string;
  let defB: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();
    await insertUsers(
      db,
      `user-${userId}`,
      "Trade Owner",
      { id: userId, role: "solo", status: "active", settings: "{}", } as never,
    );

    worldId = uid();
    await insertWorlds(db, userId, "Trade World", { id: worldId, } as never,);
    buyer = uid();
    seller = uid();
    await insertActors(db, "Buyer", { id: buyer, user_id: userId, } as never,);
    await insertActors(db, "Seller", { id: seller, user_id: userId, } as never,);
    defA = uid();
    defB = uid();
    await insertItems(db, worldId, "Potion", "consumable", { id: defA, } as never,);
    await insertItems(db, worldId, "Sword", "weapon", { id: defB, } as never,);
    buyerItem = uid();
    sellerItem = uid();
    await insertWorldItems(db, worldId, defA, { id: buyerItem, owner_actor_id: buyer, quantity: 5, } as never,);
    await insertWorldItems(db, worldId, defB, { id: sellerItem, owner_actor_id: seller, quantity: 3, } as never,);

    await new TradeService(db,).credit(buyer, worldId, 100,);
    await new TradeService(db,).credit(seller, worldId, 50,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /**
   * @param actingUserId
   */
  function authedApp(actingUserId: string = userId,): Elysia {
    return new Elysia({ name: "test-trade-auth", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: "user", }),)
      .use(tradeRoutes({ database: db, },),) as any;
  }

  test("balance endpoint returns actor balance", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/balance?actorId=${buyer}`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json();
    if (typeof body !== "object" || body === null || !("balance" in body)) {
      throw new Error("balance response missing field",);
    }

    expect(body.balance,).toBe(100,);
  });

  test("balance rejected for foreign actor", async () => {
    const strangerUser = uid();
    await insertUsers(
      db,
      `stranger-${strangerUser}`,
      "Stranger User",
      { id: strangerUser, role: "solo", status: "active", settings: "{}", } as never,
    );

    const stranger = uid();
    await db.insertInto("actors",).values({ id: stranger, display_name: "Stranger", user_id: strangerUser, },)
      .execute();

    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/balance?actorId=${stranger}`,),
    );

    expect(res.status,).toBe(403,);
  });

  test("offer creation rejected for foreign seller actor", async () => {
    const foreignUserId = uid();
    await insertUsers(
      db,
      `foreign-seller-${foreignUserId}`,
      "Foreign Seller Owner",
      { id: foreignUserId, role: "solo", status: "active", settings: "{}", } as never,
    );

    const foreignSeller = uid();
    await insertActors(db, "Foreign Seller", { id: foreignSeller, user_id: foreignUserId, } as never,);

    const before = await db.selectFrom("crafting_orders",)
      .select((eb,) => eb.fn.count<number>("id",).as("count",))
      .executeTakeFirst();

    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/offers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          buyerActorId: buyer,
          sellerActorId: foreignSeller,
          buyerItems: [{ worldItemId: buyerItem, quantity: 1, },],
          price: 1,
        },),
      },),
    );

    expect(res.status,).toBe(403,);
    const after = await db.selectFrom("crafting_orders",)
      .select((eb,) => eb.fn.count<number>("id",).as("count",))
      .executeTakeFirst();

    expect(after?.count,).toBe(before?.count,);
  });

  test("execute trades items and gold atomically", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          buyerActorId: buyer,
          sellerActorId: seller,
          buyerItems: [{ worldItemId: buyerItem, quantity: 2, },],
          sellerItems: [{ worldItemId: sellerItem, quantity: 1, },],
          price: 25,
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json();
    if (typeof body !== "object" || body === null || !("ok" in body)) {
      throw new Error("execute response missing field",);
    }

    expect(body.ok,).toBe(true,);
    expect(await new TradeService(db,).getBalance(buyer, worldId,),).toBe(75,);
    expect(await new TradeService(db,).getBalance(seller, worldId,),).toBe(75,);
  });

  test("counter + buyer-accept flows through HTTP", async () => {
    const app = authedApp();
    const svc = new TradeService(db,);
    const buyerBalBefore = await svc.getBalance(buyer, worldId,);
    const offerId = await svc.createOffer({
      worldId,
      buyerActorId: buyer,
      sellerActorId: seller,
      buyerItems: [{ worldItemId: buyerItem, quantity: 1, },],
      price: 10,
    },);

    const counterRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/offers/${offerId}/counter`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          counterActorId: seller,
          sellerItems: [{ worldItemId: sellerItem, quantity: 1, },],
          price: 12,
        },),
      },),
    );

    expect(counterRes.status,).toBe(200,);

    const acceptRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/offers/${offerId}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ actorId: buyer, },),
      },),
    );

    expect(acceptRes.status,).toBe(200,);
    expect(await svc.getBalance(buyer, worldId,),).toBe(buyerBalBefore - 12,);
  });

  test("counter rejected for foreign actor with 403", async () => {
    const app = authedApp();
    const svc = new TradeService(db,);
    const offerId = await svc.createOffer({
      worldId,
      buyerActorId: buyer,
      sellerActorId: seller,
      buyerItems: [{ worldItemId: buyerItem, quantity: 1, },],
      price: 10,
    },);

    const strangerUser = uid();
    await insertUsers(db, `sx-${strangerUser}`, "Stranger", {
      id: strangerUser,
      role: "solo",
      status: "active",
      settings: "{}",
    } as never,);

    const stranger = uid();
    await db.insertInto("actors",).values({ id: stranger, display_name: "Stranger", user_id: strangerUser, },)
      .execute();

    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/offers/${offerId}/counter`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ counterActorId: stranger, price: 1, },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("execute rejects insufficient funds with 400", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          buyerActorId: buyer,
          sellerActorId: seller,
          buyerItems: [{ worldItemId: buyerItem, quantity: 1, },],
          sellerItems: [],
          price: 999_999,
        },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("plugin onError answers VALIDATION with the 400 envelope (not the global 422)", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          buyerActorId: buyer,
          sellerActorId: seller,
          buyerItems: [{ worldItemId: buyerItem, quantity: 1, },],
          sellerItems: [],
          price: Number.MAX_SAFE_INTEGER,
        },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string; code: string; meta: { api_version: string } };
    expect(body.code,).toBe("BAD_REQUEST",);
    expect(body.meta.api_version,).toBe("1",);
  });

  test("plugin onError sanitizes VALIDATION detail to a stable message", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          buyerActorId: buyer,
          sellerActorId: seller,
          buyerItems: [],
          sellerItems: [],
          price: -1,
        },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string; code: string; meta: { api_version: string } };
    // The schema detail is logged, not echoed: the caller gets a stable message.
    expect(body.error,).toBe("Invalid request",);
    expect(body.code,).toBe("BAD_REQUEST",);
    expect(body.meta.api_version,).toBe("1",);
  });

  test("thrown handler errors answer with sanitized 500 envelope (no raw leak)", async () => {
    // mockDb has no query builder, so the balance handler throws inside
    // requireWorldAccess; the family onError must sanitize it plugin-locally
    // (this mount has no app-global handler).
    const app = new Elysia({ name: "test-trade-throw", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId, userRole: "user", }),)
      .use(tradeRoutes({ database: mockDb, },),);

    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/trade/balance?actorId=${buyer}`,),
    );

    expect(res.status,).toBe(500,);
    const body = await res.json() as { error: string; code: string; meta: { api_version: string } };
    expect(body.error,).toBe("Internal server error",);
    expect(body.code,).toBe("SERVER_ERROR",);
    expect(body.meta.api_version,).toBe("1",);
    expect(JSON.stringify(body,),).not.toContain("selectFrom",);
  });
});
