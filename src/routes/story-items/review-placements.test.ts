// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Placement review routes (075) — HTTP coverage: ownership guards mirror the
 * definition queue (404 list, 403 resolve), approve creates the instance and
 * flips status transactionally, already-resolved requests 409/200-no-op,
 * unknown ids 404.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { ItemPlacementKind, ItemPlacementStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createPlacementRequest, } from "../../story/items/placement-requests";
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
import { storyItemPlacementRoutes, } from "./review-placements";

describe("placement review routes", () => {
  let db: Kysely<DB>;
  const owner = crypto.randomUUID();
  const stranger = crypto.randomUUID();
  const npc = crypto.randomUUID();
  const actor = crypto.randomUUID();
  const worldId = crypto.randomUUID();
  const chatId = crypto.randomUUID();
  const locationId = crypto.randomUUID();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `u-${owner}`, "Owner", { id: owner, } as never,);
    await insertUsers(db, `u-${stranger}`, "Stranger", { id: stranger, } as never,);
    await insertWorlds(db, owner, "Route World", { id: worldId, } as never,);
    await insertActors(db, "Generator", { id: actor, user_id: owner, } as never,);
    await insertActors(db, "NPC", { id: npc, user_id: null, } as never,);
    await insertLocations(db, worldId, "Gate", { id: locationId, } as never,);
    await insertChats(db, "Route chat", owner, {
      id: chatId,
      world_id: worldId,
      current_location_id: locationId,
    } as never,);

    await insertChatParticipants(db, chatId, npc,);
  },);

  afterAll(async () => {
    await db?.destroy();
  },);

  /**
   * @param method
   * @param path
   * @param userId
   * @param userRole
   */
  function req(method: string, path: string, userId: string, userRole: string,): Promise<Response> {
    const app = new Elysia({ name: "test-placement-review", },)
      .derive({ as: "scoped", }, () => ({ userId, userRole, }),)
      .use(storyItemPlacementRoutes({ database: db, },),) as unknown as Elysia;

    return app.handle(new Request(`http://localhost${path}`, { method, },),);
  }

  let lastSeedItemId = "";
  async function seedRequest(kind: ItemPlacementKind,): Promise<string> {
    const itemId = await insertItems(db, worldId, `Def-${kind}-${crypto.randomUUID().slice(0, 8,)}`, "misc", {
      approved_at: new Date().toISOString(),
    },);

    lastSeedItemId = itemId;
    return createPlacementRequest({ db, }, {
      worldId: worldId,
      itemId,
      kind,
      locationId: kind === ItemPlacementKind.Location ? locationId : null,
      actorId: kind === ItemPlacementKind.Actor ? npc : null,
      quantity: 1,
      hidden: false,
      chatId: chatId,
      requestedByRole: "assistant",
    },);
  }

  test("list: owner sees pending requests, stranger gets 404", async () => {
    const requestId = await seedRequest(ItemPlacementKind.Location,);

    const ownerRes = await req("GET", `/api/worlds/${worldId}/item-placement-requests/pending`, owner, "user",);
    expect(ownerRes.status,).toBe(200,);
    const body: { data: { id: string }[]; total: number } = await ownerRes.json();
    expect(body.total,).toBeGreaterThanOrEqual(1,);
    expect(body.data.some((row,) => row.id === requestId),).toBe(true,);

    const strangerRes = await req("GET", `/api/worlds/${worldId}/item-placement-requests/pending`, stranger, "user",);
    expect(strangerRes.status,).toBe(404,);

    const missing = await req(
      "GET",
      `/api/worlds/${crypto.randomUUID()}/item-placement-requests/pending`,
      owner,
      "user",
    );

    expect(missing.status,).toBe(404,);
  });

  test("approve creates the instance and marks approved; stranger gets 403", async () => {
    const requestId = await seedRequest(ItemPlacementKind.Location,);

    const strangerRes = await req(
      "POST",
      `/api/worlds/${worldId}/item-placement-requests/${requestId}/approve`,
      stranger,
      "user",
    );

    expect(strangerRes.status,).toBe(403,);

    const res = await req(
      "POST",
      `/api/worlds/${worldId}/item-placement-requests/${requestId}/approve`,
      owner,
      "user",
    );

    expect(res.status,).toBe(200,);
    const body: { ok: boolean; id: string; instance_id: string } = await res.json();
    expect(body,).toMatchObject({ ok: true, id: requestId, },);
    expect(body.instance_id,).toBeString();

    const instance = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("id", "=", body.instance_id,)
      .executeTakeFirstOrThrow();

    expect(instance.location_id,).toBe(locationId,);

    const row = await db
      .selectFrom("item_placement_requests",)
      .selectAll()
      .where("id", "=", requestId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe(ItemPlacementStatus.Approved,);
  });

  test("approving an already-approved request is a 200 no-op; approving a rejected one is 409", async () => {
    const approved = await seedRequest(ItemPlacementKind.Location,);
    await req("POST", `/api/worlds/${worldId}/item-placement-requests/${approved}/approve`, owner, "user",);

    const noOp = await req(
      "POST",
      `/api/worlds/${worldId}/item-placement-requests/${approved}/approve`,
      owner,
      "user",
    );

    expect(noOp.status,).toBe(200,);
    const noOpBody: { ok: boolean; instance_id?: string } = await noOp.json();
    expect(noOpBody.ok,).toBe(true,);
    expect(noOpBody.instance_id,).toBeUndefined();

    const rejected = await seedRequest(ItemPlacementKind.Location,);
    await req("POST", `/api/worlds/${worldId}/item-placement-requests/${rejected}/reject`, owner, "user",);
    const conflict = await req(
      "POST",
      `/api/worlds/${worldId}/item-placement-requests/${rejected}/approve`,
      owner,
      "user",
    );

    expect(conflict.status,).toBe(409,);
  });

  test("approving a stale request (actor left the chat) is 409 and creates nothing", async () => {
    const requestId = await seedRequest(ItemPlacementKind.Actor,);

    await db.deleteFrom("chat_participants",)
      .where("chat_id", "=", chatId,)
      .where("actor_id", "=", npc,)
      .execute();

    const res = await req(
      "POST",
      `/api/worlds/${worldId}/item-placement-requests/${requestId}/approve`,
      owner,
      "user",
    );

    expect(res.status,).toBe(409,);

    const instances = await db.selectFrom("world_items",).selectAll()
      .where("item_id", "=", lastSeedItemId,).execute();

    expect(instances,).toHaveLength(0,);

    const row = await db.selectFrom("item_placement_requests",).selectAll()
      .where("id", "=", requestId,).executeTakeFirstOrThrow();

    expect(row.status,).toBe(ItemPlacementStatus.Pending,);
  });

  test("reject marks rejected without creating anything; unknown id 404", async () => {
    const requestId = await seedRequest(ItemPlacementKind.Actor,);

    const strangerRes = await req(
      "POST",
      `/api/worlds/${worldId}/item-placement-requests/${requestId}/reject`,
      stranger,
      "user",
    );

    expect(strangerRes.status,).toBe(403,);

    const res = await req(
      "POST",
      `/api/worlds/${worldId}/item-placement-requests/${requestId}/reject`,
      owner,
      "user",
    );

    expect(res.status,).toBe(200,);
    const body: { ok: boolean; id: string } = await res.json();
    expect(body,).toMatchObject({ ok: true, id: requestId, },);

    const row = await db
      .selectFrom("item_placement_requests",)
      .selectAll()
      .where("id", "=", requestId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe(ItemPlacementStatus.Rejected,);
    expect(
      await db.selectFrom("world_items",).selectAll().where("item_id", "=", lastSeedItemId,).execute(),
    ).toHaveLength(0,);

    const missing = await req(
      "POST",
      `/api/worlds/${worldId}/item-placement-requests/${crypto.randomUUID()}/reject`,
      owner,
      "user",
    );

    expect(missing.status,).toBe(404,);
  });
});
