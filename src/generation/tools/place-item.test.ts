// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * place_item tool — handler tests.
 *
 * Verifies: review_queue (the 073 default) writes a PENDING
 * item_placement_requests row (075) and creates NO instance; auto_approve
 * creates the instance immediately through placeInLocation (stacking
 * inherited); pending (approved_at NULL) definitions and unknown items are
 * refused; a chat with no current location is refused.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ItemPlacementStatus, ItemVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertItems,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { PLACE_ITEM, placeItemTool, } from "./place-item";

describe("place_item tool", () => {
  let db: Kysely<DB>;
  const userId = "user-place";
  const actorId = "actor-place";

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    // review_queue is the column default; insertWorlds without the override
    // pins the "default" premise. A second world pins auto_approve.
    await insertWorlds(db, userId, "review-world", { id: "review-world", } as never,);
    await insertWorlds(
      db,
      userId,
      "auto-world",
      { id: "auto-world", item_generation_approval: "auto_approve", } as never,
    );

    await insertActors(db, "Generator", { id: actorId, user_id: userId, } as never,);
    await insertLocations(db, "review-world", "Market", { id: "loc-review", } as never,);
    await insertLocations(db, "auto-world", "Keep", { id: "loc-auto", } as never,);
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
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  test("review_queue (the default) queues a pending request and creates no instance", async () => {
    const itemId = await insertItems(db, "review-world", "Rope", "misc", { approved_at: new Date().toISOString(), },);

    const result = await placeItemTool.handler(
      { item: "Rope", quantity: 2, },
      { db, actorId, chatId: "chat-review", },
    );

    expect(result.isError,).not.toBe(true,);
    const body = JSON.parse(result.content,);
    expect(body,).toMatchObject({ ok: true, pending: true, itemId, quantity: 2, },);
    expect(body.requestId,).toBeString();

    const request = await db
      .selectFrom("item_placement_requests",)
      .selectAll()
      .where("id", "=", body.requestId,)
      .executeTakeFirstOrThrow();

    expect(request,).toMatchObject({
      world_id: "review-world",
      item_id: itemId,
      kind: "location",
      location_id: "loc-review",
      quantity: 2,
      hidden: 0,
      status: ItemPlacementStatus.Pending,
      requested_by_role: "assistant",
    },);

    const instances = await db.selectFrom("world_items",).selectAll().execute();
    expect(instances,).toHaveLength(0,);
  });

  test("auto_approve creates the instance at the chat's current location immediately", async () => {
    const itemId = await insertItems(db, "auto-world", "Torch", "misc", { approved_at: new Date().toISOString(), },);

    const result = await placeItemTool.handler(
      { item: "Torch", quantity: 3, hidden: true, },
      { db, actorId, chatId: "chat-auto", },
    );

    expect(result.isError,).not.toBe(true,);
    const body = JSON.parse(result.content,);
    expect(body,).toMatchObject({ ok: true, locationId: "loc-auto", itemId, quantity: 3, },);
    expect(body.pending,).toBeUndefined();

    const instance = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("id", "=", body.instanceId,)
      .executeTakeFirstOrThrow();

    expect(instance,).toMatchObject({
      item_id: itemId,
      location_id: "loc-auto",
      quantity: 3,
      visibility: ItemVisibility.Hidden,
    },);

    const queued = await db.selectFrom("item_placement_requests",).selectAll().execute();
    expect(queued,).toHaveLength(0,);
  });

  test("stacking semantics are inherited from placeInLocation, not duplicated", async () => {
    const itemId = await insertItems(db, "auto-world", "Arrow", "misc", {
      approved_at: new Date().toISOString(),
      stackable: "stackable",
      max_stack: 99,
    },);

    const first = await placeItemTool.handler({ item: itemId, }, { db, actorId, chatId: "chat-auto", },);
    const second = await placeItemTool.handler({ item: "Arrow", quantity: 4, }, { db, actorId, chatId: "chat-auto", },);

    expect(JSON.parse(first.content,).ok,).toBe(true,);
    expect(JSON.parse(second.content,).ok,).toBe(true,);

    const rows = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("item_id", "=", itemId,)
      .execute();

    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.quantity,).toBe(5,);
  });

  test("a pending (approved_at NULL) definition is refused and nothing is created", async () => {
    await insertItems(db, "review-world", "Draft Blade", "weapon", { approved_at: null, },);

    const result = await placeItemTool.handler(
      { item: "Draft Blade", },
      { db, actorId, chatId: "chat-review", },
    );

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,).error,).toContain("pending review",);

    expect(await db.selectFrom("world_items",).selectAll().execute(),).toHaveLength(0,);
    expect(await db.selectFrom("item_placement_requests",).selectAll().execute(),).toHaveLength(0,);
  });

  test("an unknown item reference is refused without writing anything", async () => {
    const result = await placeItemTool.handler(
      { item: "Does Not Exist", },
      { db, actorId, chatId: "chat-review", },
    );

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,).error,).toContain("unknown item",);
    expect(await db.selectFrom("item_placement_requests",).selectAll().execute(),).toHaveLength(0,);
  });

  test("a chat with no current location is refused", async () => {
    await insertChats(db, "Locationless", userId, {
      id: "chat-lost",
      world_id: "review-world",
      current_location_id: null,
    } as never,);

    await insertItems(db, "review-world", "Lantern", "misc", { approved_at: new Date().toISOString(), },);

    const result = await placeItemTool.handler(
      { item: "Lantern", },
      { db, actorId, chatId: "chat-lost", },
    );

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,).error,).toContain("no current location",);
    expect(await db.selectFrom("item_placement_requests",).selectAll().execute(),).toHaveLength(0,);
  });

  test("invalid quantity falls back to 1 and missing context errors", async () => {
    const itemId = await insertItems(db, "review-world", "Coin", "misc", { approved_at: new Date().toISOString(), },);

    const queued = await placeItemTool.handler(
      { item: "Coin", quantity: -3, },
      { db, actorId, chatId: "chat-review", },
    );

    expect(JSON.parse(queued.content,).quantity,).toBe(1,);

    const noCtx = await placeItemTool.handler({ item: "Coin", },);
    expect(noCtx.isError,).toBe(true,);

    const noItem = await placeItemTool.handler({ quantity: 1, }, { db, actorId, chatId: "chat-review", },);
    expect(noItem.isError,).toBe(true,);

    expect(itemId,).toBeString();
  });

  test("declares create-only definition semantics in its schema", () => {
    expect(placeItemTool.name,).toBe(PLACE_ITEM,);
    const parameters = placeItemTool.parameters as { required: string[] };
    expect(parameters.required,).toEqual(["item",],);
  });
});
