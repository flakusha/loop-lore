// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * give_item tool — handler tests.
 *
 * review_queue worlds queue a PENDING item_placement_requests row (no
 * instance); auto_approve worlds create a carried instance via giveToNpc;
 * the target actor must be a chat participant; pending/unknown definitions
 * are refused.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ItemPlacementStatus, } from "../../db/enums";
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
import { GIVE_ITEM, giveItemTool, } from "./give-item";

describe("give_item tool", () => {
  let db: Kysely<DB>;
  const userId = "user-give";
  const actorId = "actor-give";
  const npcId = "npc-give";

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    await insertWorlds(db, userId, "review-world", { id: "review-world", } as never,);
    await insertWorlds(
      db,
      userId,
      "auto-world",
      { id: "auto-world", item_generation_approval: "auto_approve", } as never,
    );

    await insertActors(db, "Generator", { id: actorId, user_id: userId, } as never,);
    await insertActors(db, "NPC", { id: npcId, user_id: null, } as never,);
    await insertLocations(db, "review-world", "Camp", { id: "loc-review", } as never,);
    await insertLocations(db, "auto-world", "Inn", { id: "loc-auto", } as never,);
    await insertChats(db, "Review chat", userId, {
      id: "chat-review",
      world_id: "review-world",
      current_location_id: "loc-review",
    } as never,);

    await insertChats(db, "Auto chat", userId, {
      id: "chat-auto",
      world_id: "auto-world",
      current_location_id: "loc-auto",
    } as never,);

    await insertChatParticipants(db, "chat-review", npcId,);
    await insertChatParticipants(db, "chat-auto", npcId,);
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  test("review_queue (the default) queues a pending request and creates no instance", async () => {
    const itemId = await insertItems(db, "review-world", "Key", "key_item", {
      approved_at: new Date().toISOString(),
    },);

    const result = await giveItemTool.handler(
      { item: "Key", actor: npcId, },
      { db, actorId, chatId: "chat-review", },
    );

    expect(result.isError,).not.toBe(true,);
    const body = JSON.parse(result.content,);
    expect(body,).toMatchObject({ ok: true, pending: true, actorId: npcId, itemId, },);

    const request = await db
      .selectFrom("item_placement_requests",)
      .selectAll()
      .where("id", "=", body.requestId,)
      .executeTakeFirstOrThrow();

    expect(request,).toMatchObject({
      kind: "actor",
      actor_id: npcId,
      location_id: null,
      status: ItemPlacementStatus.Pending,
    },);

    expect(await db.selectFrom("world_items",).selectAll().execute(),).toHaveLength(0,);
  });

  test("auto_approve creates a carried instance immediately via giveToNpc", async () => {
    const itemId = await insertItems(db, "auto-world", "Potion", "consumable", {
      approved_at: new Date().toISOString(),
      stackable: "stackable",
      max_stack: 99,
    },);

    const result = await giveItemTool.handler(
      { item: "Potion", actor: npcId, quantity: 2, },
      { db, actorId, chatId: "chat-auto", },
    );

    expect(result.isError,).not.toBe(true,);
    const body = JSON.parse(result.content,);
    expect(body,).toMatchObject({ ok: true, actorId: npcId, },);
    expect(body.pending,).toBeUndefined();

    const instance = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("id", "=", body.instanceId,)
      .executeTakeFirstOrThrow();

    expect(instance,).toMatchObject({
      item_id: itemId,
      owner_actor_id: npcId,
      location_id: null,
      quantity: 2,
    },);
  });

  test("an actor outside the chat is refused", async () => {
    await insertItems(db, "review-world", "Ring", "misc", { approved_at: new Date().toISOString(), },);
    const outsider = "outsider-give";
    await insertActors(db, "Outsider", { id: outsider, user_id: null, } as never,);

    const result = await giveItemTool.handler(
      { item: "Ring", actor: outsider, },
      { db, actorId, chatId: "chat-review", },
    );

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,).error,).toContain("not a participant",);
    expect(await db.selectFrom("item_placement_requests",).selectAll().execute(),).toHaveLength(0,);
  });

  test("pending and unknown definitions are refused without writing anything", async () => {
    await insertItems(db, "review-world", "Draft Scroll", "misc", { approved_at: null, },);

    const pending = await giveItemTool.handler(
      { item: "Draft Scroll", actor: npcId, },
      { db, actorId, chatId: "chat-review", },
    );

    expect(pending.isError,).toBe(true,);
    expect(JSON.parse(pending.content,).error,).toContain("pending review",);

    const unknown = await giveItemTool.handler(
      { item: "Ghost Item", actor: npcId, },
      { db, actorId, chatId: "chat-review", },
    );

    expect(unknown.isError,).toBe(true,);
    expect(JSON.parse(unknown.content,).error,).toContain("unknown item",);

    expect(await db.selectFrom("world_items",).selectAll().execute(),).toHaveLength(0,);
    expect(await db.selectFrom("item_placement_requests",).selectAll().execute(),).toHaveLength(0,);
  });

  test("missing actor/item params and absent context error", async () => {
    const noActor = await giveItemTool.handler(
      { item: "Key", },
      { db, actorId, chatId: "chat-review", },
    );

    expect(noActor.isError,).toBe(true,);

    const noItem = await giveItemTool.handler(
      { actor: npcId, },
      { db, actorId, chatId: "chat-review", },
    );

    expect(noItem.isError,).toBe(true,);

    const noCtx = await giveItemTool.handler({ item: "Key", actor: npcId, },);
    expect(noCtx.isError,).toBe(true,);
  });

  test("declares create-only definition semantics in its schema", () => {
    expect(giveItemTool.name,).toBe(GIVE_ITEM,);
    const parameters = giveItemTool.parameters as { required: string[] };
    expect(parameters.required,).toEqual(["item", "actor",],);
  });
});
