// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pending-definition review surface (074): owner-only list + approve.
 * Also pins that pending definitions cannot spawn instances.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { approveDefinition, listPendingDefinitions, } from "../../story/items/definitions";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertItems, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { storyItemDefinitionsRoutes, } from "./definitions";
import { storyItemInstanceRoutes, } from "./instances";
import { handleApproveDefinition, handlePendingDefinitions, } from "./review";

const BASE = "http://localhost";

describe("item definition review surface (074)", () => {
  let db: Kysely<DB>;
  let sqlite: Awaited<ReturnType<typeof createTestDb>>["sqlite"];
  let ownerId: string;
  let worldId: string;
  let pendingId: string;
  let liveId: string;

  const app = (actorId: string | null, role: string | null,) =>
    new Elysia({ name: `test-review-${String(actorId,)}`, },)
      .derive(() => ({ userId: actorId, userRole: role, }))
      .use(storyItemDefinitionsRoutes({ database: db, },),)
      .use(storyItemInstanceRoutes({ database: db, },),);

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    ownerId = uid();
    await insertUsers(db, "review-owner", "Owner", { id: ownerId, } as never,);
    worldId = uid();
    await insertWorlds(db, ownerId, "Review Realm", { id: worldId, } as never,);
    // pending: raw insert leaves approved_at NULL (creation paths own the flag)
    pendingId = await insertItems(db, worldId, "Pending Charm", "misc",);
    liveId = await insertItems(
      db,
      worldId,
      "Live Sword",
      "weapon",
      { approved_at: new Date().toISOString(), } as never,
    );

    void liveId;
  },);

  afterAll(async () => {
    await sqlite.close();
  },);

  test("pending list is owner-only; a stranger gets 404", async () => {
    const stranger = uid();
    await insertUsers(db, "stranger", "Stranger", { id: stranger, } as never,);

    const ok = await app(ownerId, "user",).handle(new Request(`${BASE}/api/worlds/${worldId}/items/pending`,),);
    expect(ok.status,).toBe(200,);
    const body = await ok.json() as { total: number; data: { id: string }[] };
    expect(body.total,).toBe(1,);
    expect(body.data[0]!.id,).toBe(pendingId,);

    const denied = await app(stranger, "user",).handle(new Request(`${BASE}/api/worlds/${worldId}/items/pending`,),);
    expect(denied.status,).toBe(404,);
  });

  test("approve sets approved_at; non-owner 403; unknown id 404", async () => {
    const stranger = uid();
    await insertUsers(db, "stranger-2", "Stranger2", { id: stranger, } as never,);

    const denied = await app(stranger, "user",).handle(
      new Request(`${BASE}/api/worlds/${worldId}/items/${pendingId}/approve`, { method: "POST", },),
    );

    expect(denied.status,).toBe(403,);

    const missing = await app(ownerId, "user",).handle(
      new Request(`${BASE}/api/worlds/${worldId}/items/${uid()}/approve`, { method: "POST", },),
    );

    expect(missing.status,).toBe(404,);

    const ok = await app(ownerId, "user",).handle(
      new Request(`${BASE}/api/worlds/${worldId}/items/${pendingId}/approve`, { method: "POST", },),
    );

    expect(ok.status,).toBe(200,);
    const row = await db.selectFrom("items",).select("approved_at",).where("id", "=", pendingId,)
      .executeTakeFirstOrThrow();

    expect(row.approved_at,).not.toBeNull();
  });

  test("a pending definition cannot spawn an item instance", async () => {
    const pending2 = await insertItems(db, worldId, "Pending Ring", "misc",);
    const actorId = await insertActors(db, "Holder", { user_id: ownerId, },);
    const blocked = await app(ownerId, "user",).handle(
      new Request(`${BASE}/api/worlds/${worldId}/item-instances`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ itemId: pending2, ownerActorId: actorId, quantity: 1, },),
      },),
    );

    expect(blocked.status,).toBe(404,);

    const live = await app(ownerId, "user",).handle(
      new Request(`${BASE}/api/worlds/${worldId}/item-instances`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ itemId: liveId, ownerActorId: actorId, quantity: 1, },),
      },),
    );

    expect(live.status,).toBe(201,);
  });

  test("direct handlers + service fns: list pending, approve stamps approved_at", async () => {
    const freshPendingId = await insertItems(db, worldId, "Direct Pending", "misc",);

    const pending = await listPendingDefinitions({ db, }, worldId,);
    expect(pending.map((row,) => row.id),).toContain(freshPendingId,);

    const listRes = await handlePendingDefinitions(db, worldId, ownerId, "user",);
    expect(listRes.status,).toBe(200,);

    const approvedId = await approveDefinition({ db, }, worldId, freshPendingId,);
    expect(approvedId,).toBe(freshPendingId,);

    const row = await db.selectFrom("items",).select("approved_at",).where("id", "=", freshPendingId,)
      .executeTakeFirst();

    expect(row?.approved_at,).not.toBeNull();

    const approveRes = await handleApproveDefinition(db, worldId, freshPendingId, ownerId, "user",);
    expect(approveRes.status,).toBe(200,);
    expect(await approveRes.json(),).toMatchObject({ ok: true, id: freshPendingId, },);
  });
});
