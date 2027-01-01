// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NPC trade routes with an injected TradeService stub: covers the auth,
 * world-access and actor-ownership gates plus success/failure transfers.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { TradeService, } from "../../services/trade";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { npcTradeRoutes, } from "./npc";
import type { TradeRoutesOptions, } from "./shared";

describe("npcTradeRoutes", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let sqlite: Database;
  let ownerId: string;
  let strangerId: string;
  let actorId: string;
  let worldId: string;
  let svcResult: Record<string, unknown>;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    ownerId = uid();
    strangerId = uid();
    await insertUsers(db, `owner-${ownerId}`, "Trader", { id: ownerId, } as never,);
    await insertUsers(db, `stranger-${strangerId}`, "Stranger", { id: strangerId, } as never,);
    worldId = uid();
    await insertWorlds(db, ownerId, "Trade World", { id: worldId, rpg_enabled: 1, rpg_trading: 1, } as never,);
    actorId = uid();
    await insertActors(db, "Buyer", { id: actorId, user_id: ownerId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  let appSeq = 0;

  function makeApp(requesterId: string | null = ownerId,) {
    const opts: TradeRoutesOptions = {
      database: db,
      svc: () => ({
        buyFromNpc: async () => svcResult,
        sellToNpc: async () => svcResult,
      } as unknown as TradeService),
    };

    const app = new Elysia({ name: `test-npc-trade-${++appSeq}`, },);
    if (requesterId) {
      app.derive(() => ({ userId: requesterId, userRole: "user", }));
    }

    return app.use(npcTradeRoutes(opts,),);
  }

  const buyUrl = () => `http://localhost/api/worlds/${worldId}/trade/buy-from-npc`;
  const sellUrl = () => `http://localhost/api/worlds/${worldId}/trade/sell-to-npc`;
  const buyBody = () =>
    JSON.stringify({
      buyerActorId: actorId,
      npcActorId: uid(),
      sellerItems: [{ worldItemId: uid(), quantity: 1, },],
      price: 10,
    },);

  test("401 without an authenticated user", async () => {
    const res = await makeApp(null,).handle(
      new Request(buyUrl(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: buyBody(),
      },),
    );

    expect(res.status,).toBe(401,);
  });

  test("404 for an unknown world", async () => {
    const res = await makeApp().handle(
      new Request(
        `http://localhost/api/worlds/${uid()}/trade/buy-from-npc`,
        { method: "POST", headers: { "content-type": "application/json", }, body: buyBody(), },
      ),
    );

    expect(res.status,).toBe(404,);
  });

  test("404 when the buyer actor does not exist (ownership denial)", async () => {
    const res = await makeApp().handle(
      new Request(buyUrl(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          buyerActorId: uid(),
          npcActorId: uid(),
          sellerItems: [{ worldItemId: uid(), quantity: 1, },],
          price: 10,
        },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("400 with the service reason when the trade fails", async () => {
    svcResult = { success: false, reason: "NPC has no such item", };
    const res = await makeApp().handle(
      new Request(buyUrl(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: buyBody(),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { message?: string; error?: string };
    expect(body.message ?? body.error,).toContain("NPC has no such item",);
  });

  test("200 success transfer echoes the executed trade", async () => {
    svcResult = { success: true, pricePaid: 10, itemsRequested: ["i-1",], };
    const res = await makeApp().handle(
      new Request(buyUrl(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: buyBody(),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; pricePaid: number };
    expect(body.ok,).toBe(true,);
    expect(body.pricePaid,).toBe(10,);
  });

  test("sell-to-npc 200 success path", async () => {
    svcResult = { success: true, pricePaid: 5, itemsOffered: ["i-2",], };
    const res = await makeApp().handle(
      new Request(sellUrl(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          sellerActorId: actorId,
          npcActorId: uid(),
          buyerItems: [{ worldItemId: uid(), quantity: 2, },],
          price: 5,
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; pricePaid: number };
    expect(body.ok,).toBe(true,);
    expect(body.pricePaid,).toBe(5,);
  });
});
