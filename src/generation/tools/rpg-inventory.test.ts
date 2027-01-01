// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** rpg_inventory_list / rpg_trade_balance tool handler tests. */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertItems,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { rpgInventoryListTool, rpgTradeBalanceTool, rpgTradeOffersTool, } from "./rpg-inventory";

describe("rpg LLM read tools", () => {
  let db: Kysely<DB>;
  const userId = "user-rpg-tool";
  const actorId = "actor-rpg-tool";
  const npcId = "npc-rpg-tool";

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    await insertWorlds(db, userId, "econ-world", {
      id: "world-econ",
      rpg_enabled: 1,
      rpg_economy: 1,
      rpg_trading: 1,
    } as never,);

    await insertWorlds(db, userId, "noecon-world", {
      id: "world-noecon",
      rpg_enabled: 1,
      rpg_economy: 0,
      rpg_trading: 0,
    } as never,);

    await insertActors(db, "Player", { id: actorId, user_id: userId, } as never,);
    await insertActors(db, "NPC", { id: npcId, user_id: null, } as never,);
    await insertLocations(db, "world-econ", "Camp", { id: "loc-econ", } as never,);
    await insertLocations(db, "world-noecon", "Inn", { id: "loc-noecon", } as never,);
    await insertChats(
      db,
      "Econ chat",
      userId,
      { id: "chat-econ", world_id: "world-econ", current_location_id: "loc-econ", } as never,
    );

    await insertChats(
      db,
      "Noecon chat",
      userId,
      { id: "chat-noecon", world_id: "world-noecon", current_location_id: "loc-noecon", } as never,
    );

    await insertChatParticipants(db, "chat-econ", actorId,);
    await insertChatParticipants(db, "chat-econ", npcId,);
    await insertChatParticipants(db, "chat-noecon", actorId,);
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  test("rpg_inventory_list returns actor items when economy enabled", async () => {
    const swordId = await insertItems(db, "world-econ", "Sword", "weapon", {},);
    const potionId = await insertItems(db, "world-econ", "Potion", "consumable", {},);
    await db
      .insertInto("actor_items",)
      .values(
        {
          id: "ai-1",
          actor_id: npcId,
          item_id: swordId,
          name: "Sword",
          item_type: "weapon",
          quantity: 1,
          equipped: 0,
        } as never,
      )
      .execute();

    await db
      .insertInto("actor_items",)
      .values(
        {
          id: "ai-2",
          actor_id: npcId,
          item_id: potionId,
          name: "Potion",
          item_type: "consumable",
          quantity: 2,
          equipped: 1,
        } as never,
      )
      .execute();

    const result = await rpgInventoryListTool.handler(
      { actor: npcId, },
      { db, actorId, chatId: "chat-econ", } as never,
    );

    expect(result.isError,).not.toBe(true,);
    const body = JSON.parse(result.content,);
    expect(body.ok,).toBe(true,);
    expect(body.actorId,).toBe(npcId,);
    expect(body.items.map((i: { name: string },) => i.name),).toEqual(["Potion", "Sword",],);
    expect(body.items.find((i: { name: string },) => i.name === "Potion").quantity,).toBe(2,);
  });

  test("rpg_trade_balance returns balances when economy enabled", async () => {
    await db.insertInto("actor_currencies",).values(
      { id: "cur-1", actor_id: npcId, world_id: "world-econ", currency_type: "gold", balance: 150, } as never,
    ).execute();

    await db.insertInto("actor_currencies",).values(
      { id: "cur-2", actor_id: npcId, world_id: "world-econ", currency_type: "silver", balance: 20, } as never,
    ).execute();

    const result = await rpgTradeBalanceTool.handler(
      {},
      { db, actorId: npcId, chatId: "chat-econ", } as never,
    );

    expect(result.isError,).not.toBe(true,);
    const body = JSON.parse(result.content,);
    expect(body.ok,).toBe(true,);
    expect(body.actorId,).toBe(npcId,);
    expect(body.balances,).toEqual([
      { id: "cur-1", currency_type: "gold", balance: 150, },
      { id: "cur-2", currency_type: "silver", balance: 20, },
    ],);
  });

  test("denies when RPG economy is disabled", async () => {
    const inv = await rpgInventoryListTool.handler(
      { actor: actorId, },
      { db, actorId, chatId: "chat-noecon", } as never,
    );

    const bal = await rpgTradeBalanceTool.handler(
      { actor: actorId, },
      { db, actorId, chatId: "chat-noecon", } as never,
    );

    expect(inv.isError,).toBe(true,);
    expect(bal.isError,).toBe(true,);
    expect(JSON.parse(inv.content,).reason,).toBe("rpg_economy_disabled",);
    expect(JSON.parse(bal.content,).reason,).toBe("rpg_economy_disabled",);
  });

  test("denies non-participant actor", async () => {
    const result = await rpgInventoryListTool.handler(
      { actor: "not-in-chat", },
      { db, actorId, chatId: "chat-econ", } as never,
    );

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,).error,).toContain("not a participant",);
  });

  test("rpg_trade_offers lists offers when trading enabled and denies when disabled", async () => {
    const ok = await rpgTradeOffersTool.handler(
      { actor: npcId, },
      { db, actorId, chatId: "chat-econ", } as never,
    );

    expect(ok.isError,).not.toBe(true,);
    const body = JSON.parse(ok.content,);
    expect(body.ok,).toBe(true,);
    expect(body.actorId,).toBe(npcId,);
    expect(Array.isArray(body.offers,),).toBe(true,);

    const denied = await rpgTradeOffersTool.handler(
      { actor: actorId, },
      { db, actorId, chatId: "chat-noecon", } as never,
    );

    expect(denied.isError,).toBe(true,);
    expect(JSON.parse(denied.content,).reason,).toBe("rpg_trading_disabled",);
  });
});
