// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Loot claim / steal attempt LLM tool handler tests. */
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
import { rpgLootClaimTool, rpgStealAttemptTool, } from "./rpg-loot";

describe("rpg loot/steal LLM tools", () => {
  let db: Kysely<DB>;
  const userId = "user-loot";
  const actorId = "actor-thief";
  const npcId = "npc-victim";

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    await insertWorlds(
      db,
      userId,
      "loot-world",
      { id: "world-loot", rpg_enabled: 1, rpg_loot: 1, rpg_theft: 1, } as never,
    );

    await insertWorlds(
      db,
      userId,
      "off-world",
      { id: "world-off", rpg_enabled: 1, rpg_loot: 0, rpg_theft: 0, } as never,
    );

    await insertActors(db, "Player", { id: actorId, user_id: userId, } as never,);
    await insertActors(db, "NPC", { id: npcId, user_id: null, } as never,);
    await insertLocations(db, "world-loot", "Camp", { id: "loc-loot", } as never,);
    await insertLocations(db, "world-off", "Inn", { id: "loc-off", } as never,);
    await insertChats(
      db,
      "Loot chat",
      userId,
      { id: "chat-loot", world_id: "world-loot", current_location_id: "loc-loot", } as never,
    );

    await insertChats(
      db,
      "Off chat",
      userId,
      { id: "chat-off", world_id: "world-off", current_location_id: "loc-off", } as never,
    );

    await insertChatParticipants(db, "chat-loot", actorId,);
    await insertChatParticipants(db, "chat-loot", npcId,);
    await insertChatParticipants(db, "chat-off", actorId,);
    await insertChatParticipants(db, "chat-off", npcId,);

    await db.insertInto("items",).values({
      id: "item-def-1",
      world_id: "world-loot",
      name: "Gem",
      description: "Shiny",
      category: "misc",
      rarity: "common",
      stackable: "stackable",
      max_stack: 10,
      properties: "{}",
      value: 1,
      weight: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as never,).execute();
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  test("rpg_loot_claim claims unowned world item and is loot-gated", async () => {
    await db.insertInto("world_items",).values({
      id: "wi-loot-1",
      world_id: "world-loot",
      item_id: "item-def-1",
      location_id: "loc-loot",
      owner_actor_id: null,
      quantity: 2,
    } as never,).execute();

    const result = await rpgLootClaimTool.handler(
      { worldItemId: "wi-loot-1", quantity: 1, },
      { db, actorId, chatId: "chat-loot", } as never,
    );

    expect(result.isError,).not.toBe(true,);
    const body = JSON.parse(result.content,);
    expect(body.ok,).toBe(true,);
    expect(body.claimed,).toBe(true,);

    const rows = await db.selectFrom("world_items",).selectAll().where("item_id", "=", "item-def-1",).where(
      "world_id",
      "=",
      "world-loot",
    ).execute();

    const owned = rows.find((r,) => r.owner_actor_id === actorId);
    expect(owned,).toBeTruthy();
    expect(Number(owned?.quantity ?? 0,),).toBe(1,);

    const disabled = await rpgLootClaimTool.handler(
      { worldItemId: "wi-loot-1", },
      { db, actorId, chatId: "chat-off", } as never,
    );

    expect(disabled.isError,).toBe(true,);
    expect(JSON.parse(disabled.content,).reason,).toBe("rpg_loot_disabled",);
  });

  test("rpg_steal_attempt is contested, no silent transfer, theft-gated", async () => {
    await db.insertInto("world_items",).values({
      id: "wi-owned-1",
      world_id: "world-loot",
      item_id: "item-def-1",
      location_id: null,
      owner_actor_id: npcId,
      quantity: 1,
    } as never,).execute();

    const originalRandom = Math.random;
    Math.random = () => 0.99; // attacker high roll
    let won: Record<string, unknown>;
    try {
      const result = await rpgStealAttemptTool.handler(
        { worldItemId: "wi-owned-1", },
        { db, actorId, chatId: "chat-loot", } as never,
      );

      expect(result.isError,).not.toBe(true,);
      won = JSON.parse(result.content,);
    } finally {
      Math.random = originalRandom;
    }

    expect(won.contested,).toBe(true,);
    expect(typeof won.attackerRoll,).toBe("number",);
    expect(typeof won.defenderRoll,).toBe("number",);

    // If it succeeded, actor owns it; if it failed, npc still owns it. No silent transfer.
    const ownedByThief = await db.selectFrom("world_items",).selectAll().where("world_id", "=", "world-loot",)
      .where("item_id", "=", "item-def-1",).where("owner_actor_id", "=", actorId,).executeTakeFirst();
    const ownedByVictim = await db.selectFrom("world_items",).selectAll().where("world_id", "=", "world-loot",)
      .where("item_id", "=", "item-def-1",).where("owner_actor_id", "=", npcId,).executeTakeFirst();

    if (won.stolen === true) {
      expect(ownedByThief?.owner_actor_id,).toBe(actorId,);
      expect(ownedByVictim,).toBeUndefined();
    } else {
      expect(ownedByVictim?.owner_actor_id,).toBe(npcId,);
      expect(ownedByThief,).toBeUndefined();
    }

    const disabled = await rpgStealAttemptTool.handler(
      { worldItemId: "wi-owned-1", },
      { db, actorId, chatId: "chat-off", } as never,
    );

    expect(disabled.isError,).toBe(true,);
    expect(JSON.parse(disabled.content,).reason,).toBe("rpg_theft_disabled",);
  });

  test("rpg_steal_attempt rejects unowned item", async () => {
    await db.insertInto("world_items",).values({
      id: "wi-loose-1",
      world_id: "world-loot",
      item_id: "item-def-1",
      location_id: "loc-loot",
      owner_actor_id: null,
      quantity: 1,
    } as never,).execute();

    const result = await rpgStealAttemptTool.handler(
      { worldItemId: "wi-loose-1", },
      { db, actorId, chatId: "chat-loot", } as never,
    );

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,).reason,).toBe("item_unowned",);
  });
});
