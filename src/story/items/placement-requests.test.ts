// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Placement request queue (075) service tests: definition resolution,
 * pending queue writes, transactional approve (instance created through the
 * placement services + status flip in one transaction), reject semantics.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ItemPlacementKind, ItemPlacementStatus, ItemVisibility, } from "../../db/enums";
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
import {
  approvePlacementRequest,
  createPlacementRequest,
  listPendingPlacementRequests,
  rejectPlacementRequest,
  resolveItemDefinition,
} from "./placement-requests";
import type { ItemState, } from "./types";

describe("placement request queue", () => {
  let db: Kysely<DB>;
  let state: ItemState;
  const userId = "user-pq";
  const actorId = "actor-pq";

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    state = { db, };
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    await insertWorlds(db, userId, "world-pq", { id: "world-pq", } as never,);
    await insertActors(db, "Participant", { id: actorId, user_id: userId, } as never,);
    await insertLocations(db, "world-pq", "Tavern", { id: "loc-pq", } as never,);
    await insertLocations(db, "world-pq", "Cellar", { id: "loc-other", } as never,);
    await insertWorlds(db, userId, "foreign-world", { id: "foreign-world", } as never,);
    await insertLocations(db, "foreign-world", "Foreign Keep", { id: "loc-foreign", } as never,);
    await insertChats(db, "PQ chat", userId, {
      id: "chat-pq",
      world_id: "world-pq",
      current_location_id: "loc-pq",
    } as never,);

    await insertChatParticipants(db, "chat-pq", actorId,);
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  async function insertDefinition(name: string, opts: { id?: string; approved?: boolean } = {},): Promise<string> {
    return insertItems(db, "world-pq", name, "misc", {
      id: opts.id,
      approved_at: opts.approved === false ? null : new Date().toISOString(),
    },);
  }

  test("resolveItemDefinition finds by id, then exact name; misses unknown", async () => {
    const id = await insertDefinition("Iron Sword",);

    expect((await resolveItemDefinition(state, "world-pq", id,))?.id,).toBe(id,);
    expect((await resolveItemDefinition(state, "world-pq", "Iron Sword",))?.id,).toBe(id,);
    // exact-name lookup is case-sensitive: a casing miss is a miss.
    expect(await resolveItemDefinition(state, "world-pq", "iron sword",),).toBeUndefined();
    expect(await resolveItemDefinition(state, "world-pq", "No Such Item",),).toBeUndefined();
  });

  test("createPlacementRequest writes a pending row; list returns it oldest first", async () => {
    const itemId = await insertDefinition("Rope",);
    const first = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Location,
      locationId: "loc-pq",
      quantity: 2,
      hidden: true,
      chatId: "chat-pq",
      requestedByRole: "assistant",
    },);

    const second = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Actor,
      actorId,
      quantity: 1,
      hidden: false,
      chatId: "chat-pq",
      requestedByRole: "user",
    },);

    const pending = await listPendingPlacementRequests(state, "world-pq",);
    expect(pending.map((row,) => row.id),).toEqual([first, second,],);
    expect(pending[0],).toMatchObject({
      kind: "location",
      location_id: "loc-pq",
      actor_id: null,
      quantity: 2,
      hidden: 1,
      status: "pending",
      requested_by_role: "assistant",
      resolved_at: null,
    },);
  });

  test("approve creates the instance through placeInLocation and marks approved", async () => {
    const itemId = await insertDefinition("Torch",);
    const requestId = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Location,
      locationId: "loc-pq",
      quantity: 3,
      hidden: true,
      chatId: "chat-pq",
      requestedByRole: "assistant",
    },);

    const result = await approvePlacementRequest(state, "world-pq", requestId,);
    expect(result,).toMatchObject({ outcome: "approved", instanceId: expect.any(String,), },);

    const instance = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("id", "=", (result as { instanceId: string }).instanceId,)
      .executeTakeFirstOrThrow();

    expect(instance,).toMatchObject({
      item_id: itemId,
      location_id: "loc-pq",
      quantity: 3,
      visibility: ItemVisibility.Hidden,
    },);

    const row = await db
      .selectFrom("item_placement_requests",)
      .selectAll()
      .where("id", "=", requestId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe(ItemPlacementStatus.Approved,);
    expect(row.resolved_at,).not.toBeNull();

    // Already-approved: no-op, no second instance.
    const again = await approvePlacementRequest(state, "world-pq", requestId,);
    expect(again,).toMatchObject({ outcome: "already_approved", },);
    const count = await db
      .selectFrom("world_items",)
      .select((eb,) => eb.fn.count("id",).as("n",))
      .where("item_id", "=", itemId,)
      .executeTakeFirstOrThrow();

    expect(Number(count.n,),).toBe(1,);
  });

  test("approving a request whose definition was deleted resolves to null (cascade), creating nothing", async () => {
    const itemId = await insertDefinition("Doomed",);
    const requestId = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Location,
      locationId: "loc-pq",
      quantity: 1,
      hidden: false,
      chatId: "chat-pq",
      requestedByRole: "assistant",
    },);

    await db.deleteFrom("items",).where("id", "=", itemId,).execute();

    expect(await approvePlacementRequest(state, "world-pq", requestId,),).toBeNull();

    const instances = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("item_id", "=", itemId,)
      .execute();

    expect(instances,).toHaveLength(0,);
  });

  test("approving a request whose definition went back to review is stale and creates nothing", async () => {
    const itemId = await insertDefinition("Recalled",);
    const requestId = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Location,
      locationId: "loc-pq",
      quantity: 1,
      hidden: false,
      chatId: "chat-pq",
      requestedByRole: "assistant",
    },);

    await db.updateTable("items",)
      .set({ approved_at: null, },)
      .where("id", "=", itemId,)
      .execute();

    expect(await approvePlacementRequest(state, "world-pq", requestId,),).toMatchObject({
      outcome: "stale",
      reason: "definition_pending",
    },);

    const row = await db.selectFrom("item_placement_requests",).selectAll()
      .where("id", "=", requestId,).executeTakeFirstOrThrow();

    expect(row.status,).toBe(ItemPlacementStatus.Pending,);

    const instances = await db.selectFrom("world_items",).selectAll()
      .where("item_id", "=", itemId,).execute();

    expect(instances,).toHaveLength(0,);
  });

  test("approving a give request whose actor left the chat is stale and creates nothing", async () => {
    const itemId = await insertDefinition("Parting Gift",);
    const requestId = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Actor,
      actorId,
      quantity: 1,
      hidden: false,
      chatId: "chat-pq",
      requestedByRole: "assistant",
    },);

    await db.deleteFrom("chat_participants",)
      .where("chat_id", "=", "chat-pq",)
      .where("actor_id", "=", actorId,)
      .execute();

    expect(await approvePlacementRequest(state, "world-pq", requestId,),).toMatchObject({
      outcome: "stale",
      reason: "actor_left_chat",
    },);

    const instances = await db.selectFrom("world_items",).selectAll()
      .where("item_id", "=", itemId,).execute();

    expect(instances,).toHaveLength(0,);
  });

  test("approve of an actor-kind request creates a carried instance", async () => {
    const itemId = await insertDefinition("Amulet",);
    const requestId = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Actor,
      actorId,
      quantity: 1,
      hidden: false,
      chatId: "chat-pq",
      requestedByRole: "user",
    },);

    const result = await approvePlacementRequest(state, "world-pq", requestId,);
    expect(result,).toMatchObject({ outcome: "approved", },);

    const instance = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("item_id", "=", itemId,)
      .executeTakeFirstOrThrow();

    expect(instance,).toMatchObject({ owner_actor_id: actorId, location_id: null, },);
  });

  test("a stale approve (location outside the world) refuses with no instance and stays pending", async () => {
    const itemId = await insertDefinition("Crate",);
    // location_id outside the world is re-checked inside the transaction.
    const requestId = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Location,
      locationId: "loc-foreign",
      quantity: 1,
      hidden: false,
      chatId: "chat-pq",
      requestedByRole: "assistant",
    },);

    expect(await approvePlacementRequest(state, "world-pq", requestId,),).toMatchObject({
      outcome: "stale",
      reason: "location_missing",
    },);

    const row = await db
      .selectFrom("item_placement_requests",)
      .selectAll()
      .where("id", "=", requestId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe(ItemPlacementStatus.Pending,);
    expect(row.resolved_at,).toBeNull();

    const instances = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("item_id", "=", itemId,)
      .execute();

    expect(instances,).toHaveLength(0,);
  });

  test("unknown or foreign request ids resolve to null", async () => {
    expect(await approvePlacementRequest(state, "world-pq", "missing",),).toBeNull();
    expect(await rejectPlacementRequest(state, "world-pq", "missing",),).toBeNull();
  });

  test("concurrent approvals claim the request once and mint one instance", async () => {
    const itemId = await insertDefinition("Ration",);
    const requestId = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Location,
      locationId: "loc-pq",
      quantity: 1,
      hidden: false,
      chatId: "chat-pq",
      requestedByRole: "user",
    },);

    const results = await Promise.all([
      approvePlacementRequest(state, "world-pq", requestId,),
      approvePlacementRequest(state, "world-pq", requestId,),
    ],);

    expect(results.map((r,) => r?.outcome).sort(),).toEqual(["approved", "conflict_resolved",],);

    const instances = await db
      .selectFrom("world_items",)
      .select("id",)
      .where("item_id", "=", itemId,)
      .execute();

    expect(instances,).toHaveLength(1,);
  });

  test("reject marks rejected, creates nothing; re-reject no-ops; approve conflicts", async () => {
    const itemId = await insertDefinition("Gem",);
    const requestId = await createPlacementRequest(state, {
      worldId: "world-pq",
      itemId,
      kind: ItemPlacementKind.Location,
      locationId: "loc-pq",
      quantity: 1,
      hidden: false,
      chatId: "chat-pq",
      requestedByRole: "assistant",
    },);

    expect(await rejectPlacementRequest(state, "world-pq", requestId,),).toMatchObject({ outcome: "rejected", },);
    expect(await rejectPlacementRequest(state, "world-pq", requestId,),).toMatchObject({ outcome: "rejected", },);
    expect(await approvePlacementRequest(state, "world-pq", requestId,),).toMatchObject({
      outcome: "conflict_resolved",
    },);

    const instances = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("item_id", "=", itemId,)
      .execute();

    expect(instances,).toHaveLength(0,);
  });
});
