// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Mutating RPG LLM tool handler tests. */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import {
  rpgTradeOfferAcceptTool,
  rpgTradeOfferCancelTool,
  rpgTradeOfferCreateTool,
  rpgTransferCurrencyTool,
} from "./rpg-mutate";

describe("rpg LLM mutating tools", () => {
  let db: Kysely<DB>;
  const userId = "user-rpg-mut";
  const actorId = "actor-rpg-mut";
  const npcId = "npc-rpg-mut";

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    await insertWorlds(
      db,
      userId,
      "econ-world",
      { id: "world-econ", rpg_enabled: 1, rpg_economy: 1, rpg_trading: 1, } as never,
    );

    await insertWorlds(
      db,
      userId,
      "off-world",
      { id: "world-off", rpg_enabled: 1, rpg_economy: 0, rpg_trading: 0, } as never,
    );

    await insertActors(db, "Player", { id: actorId, user_id: userId, } as never,);
    await insertActors(db, "NPC", { id: npcId, user_id: null, } as never,);
    await insertLocations(db, "world-econ", "Camp", { id: "loc-econ", } as never,);
    await insertLocations(db, "world-off", "Inn", { id: "loc-off", } as never,);
    await insertChats(
      db,
      "Econ chat",
      userId,
      { id: "chat-econ", world_id: "world-econ", current_location_id: "loc-econ", } as never,
    );

    await insertChats(
      db,
      "Off chat",
      userId,
      { id: "chat-off", world_id: "world-off", current_location_id: "loc-off", } as never,
    );

    await insertChatParticipants(db, "chat-econ", actorId,);
    await insertChatParticipants(db, "chat-econ", npcId,);
    await insertChatParticipants(db, "chat-off", actorId,);
    await insertChatParticipants(db, "chat-off", npcId,);
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  test("rpg_transfer_currency moves balance atomically", async () => {
    await db.insertInto("actor_currencies",).values(
      { id: "c1", actor_id: actorId, world_id: "world-econ", currency_type: "gold", balance: 100, } as never,
    ).execute();

    const result = await rpgTransferCurrencyTool.handler(
      { toActorId: npcId, currency: "gold", amount: 30, },
      { db, actorId, chatId: "chat-econ", } as never,
    );

    expect(result.isError,).not.toBe(true,);
    const body = JSON.parse(result.content,);
    expect(body.ok,).toBe(true,);
    expect(body.fromBalance,).toBe(70,);

    const sender = await db.selectFrom("actor_currencies",).select("balance",).where("id", "=", "c1",)
      .executeTakeFirstOrThrow();

    const receiver = await db.selectFrom("actor_currencies",).select("balance",).where("actor_id", "=", npcId,).where(
      "world_id",
      "=",
      "world-econ",
    ).where("currency_type", "=", "gold",).executeTakeFirstOrThrow();

    expect(sender.balance,).toBe(70,);
    expect(receiver.balance,).toBe(30,);
  });

  test("rpg_transfer_currency rejects insufficient balance and disabled economy", async () => {
    await db.insertInto("actor_currencies",).values(
      { id: "c1", actor_id: actorId, world_id: "world-econ", currency_type: "gold", balance: 5, } as never,
    ).execute();

    const low = await rpgTransferCurrencyTool.handler(
      { toActorId: npcId, currency: "gold", amount: 30, },
      { db, actorId, chatId: "chat-econ", } as never,
    );

    expect(low.isError,).toBe(true,);
    expect(JSON.parse(low.content,).error,).toContain("insufficient",);

    const disabled = await rpgTransferCurrencyTool.handler(
      { toActorId: npcId, currency: "gold", amount: 1, },
      { db, actorId, chatId: "chat-off", } as never,
    );

    expect(disabled.isError,).toBe(true,);
    expect(JSON.parse(disabled.content,).reason,).toBe("rpg_economy_disabled",);
  });

  test("trade offer create/accept/cancel work and are trading-gated", async () => {
    const created = await rpgTradeOfferCreateTool.handler(
      { sellerActorId: npcId, price: 10, buyerItems: [], },
      { db, actorId, chatId: "chat-econ", } as never,
    );

    expect(created.isError,).not.toBe(true,);
    const createdBody = JSON.parse(created.content,);
    expect(createdBody.ok,).toBe(true,);
    expect(typeof createdBody.offerId,).toBe("string",);

    const cancelled = await rpgTradeOfferCancelTool.handler(
      { offerId: createdBody.offerId, },
      { db, actorId, chatId: "chat-econ", } as never,
    );

    expect(cancelled.isError,).not.toBe(true,);
    expect(JSON.parse(cancelled.content,).ok,).toBe(true,);

    const created2 = await rpgTradeOfferCreateTool.handler(
      { sellerActorId: npcId, price: 0, buyerItems: [], },
      { db, actorId, chatId: "chat-econ", } as never,
    );

    const offer2 = JSON.parse(created2.content,).offerId as string;

    const accepted = await rpgTradeOfferAcceptTool.handler(
      { offerId: offer2, },
      { db, actorId: npcId, chatId: "chat-econ", } as never,
    );

    expect(accepted.isError,).not.toBe(true,);
    expect(JSON.parse(accepted.content,).ok,).toBe(true,);

    const disabled = await rpgTradeOfferCreateTool.handler(
      { sellerActorId: npcId, price: 1, buyerItems: [], },
      { db, actorId, chatId: "chat-off", } as never,
    );

    expect(disabled.isError,).toBe(true,);
    expect(JSON.parse(disabled.content,).reason,).toBe("rpg_trading_disabled",);
  });
});
