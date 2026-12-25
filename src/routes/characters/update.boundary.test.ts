// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TASK-031 boundary guard on PUT /api/actors/:actorId.
 *
 * A character update carrying world-owned fields must be rejected with 422
 * (naming the fields) without touching the row, while legitimate character
 * writes — including shared keys like `description` — keep working. The
 * guard sits behind the ownership check, so unauthorized callers still get
 * their auth error.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { NsfwSection, } from "../../config/sections";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import type { HandlerOpts, } from "./types";
import { updateRoutes, } from "./update";

/** NSFW fixture matching src/routes/nsfw/*.test.ts. */
function makeConfig(): Config {
  return { nsfw: new NsfwSection({},), } as unknown as Config;
}

const BASE = "http://localhost";

/**
 * @param db
 * @param userId
 */
function appWithAuth(db: Kysely<DB>, userId: string | null,): Elysia {
  return appWithAuthRole(db, userId, "user",);
}

/**
 * @param db
 * @param userId
 * @param userRole
 */
function appWithAuthRole(db: Kysely<DB>, userId: string | null, userRole: string,): Elysia {
  return new Elysia({ name: "test-update-boundary", },)
    .derive(() => ({ userId, userRole, }))
    .use(updateRoutes({ database: db, config: makeConfig(), } as HandlerOpts,),) as unknown as Elysia;
}

/**
 * @param db
 * @param id
 */
async function currentVersion(db: Kysely<DB>, id: string,): Promise<number> {
  const row = await db
    .selectFrom("actors",)
    .select("row_version",)
    .where("id", "=", id,)
    .executeTakeFirst();

  if (!row) { throw new Error(`actor ${id} missing`,); }
  return row.row_version;
}

describe("PUT /api/actors/:actorId — character/world boundary", () => {
  let db: Kysely<DB>;
  let sqlite: Awaited<ReturnType<typeof createTestDb>>["sqlite"];
  let ownerId: string;
  let actorId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());

    ownerId = uid();
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    actorId = uid();
    await insertActors(db, "Boundary Char", {
      id: actorId,
      actor_type: "npc",
      owner_id: ownerId,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
    } as never,);
  },);

  afterAll(async () => {
    await sqlite.close();
  },);

  test("rejects world-owned fields with 422 naming them, without writing the row", async () => {
    const res = await appWithAuth(db, ownerId,).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          displayName: "Renamed",
          lore: "world lore",
          contentVersion: await currentVersion(db, actorId,),
        },),
      },),
    );

    expect(res.status,).toBe(422,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain('"lore"',);
    expect(body.error,).toContain("world-owned",);
    expect(body.error,).not.toContain("displayName",);

    const row = await db
      .selectFrom("actors",)
      .select("display_name",)
      .where("id", "=", actorId,)
      .executeTakeFirst();

    expect(row?.display_name,).toBe("Boundary Char",);
  });

  test("legitimate character fields still update (no over-blocking)", async () => {
    const res = await appWithAuth(db, ownerId,).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          displayName: "Renamed",
          personality: "witty",
          contentVersion: await currentVersion(db, actorId,),
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const row = await db
      .selectFrom("actors",)
      .select(["display_name", "personality",],)
      .where("id", "=", actorId,)
      .executeTakeFirst();

    expect(row?.display_name,).toBe("Renamed",);
    expect(row?.personality,).toBe("witty",);
  });

  test("shared key `description` still updates", async () => {
    const res = await appWithAuth(db, ownerId,).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ description: "card text", contentVersion: await currentVersion(db, actorId,), },),
      },),
    );

    expect(res.status,).toBe(200,);
    const row = await db
      .selectFrom("actors",)
      .select("description",)
      .where("id", "=", actorId,)
      .executeTakeFirst();

    expect(row?.description,).toBe("card text",);
  });

  test("persists alternateGreetings as JSON", async () => {
    const greetings = ["Hello, traveler.", "The road is long.",];
    const res = await appWithAuth(db, ownerId,).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          alternateGreetings: greetings,
          contentVersion: await currentVersion(db, actorId,),
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const row = await db
      .selectFrom("actors",)
      .select("alternate_greetings",)
      .where("id", "=", actorId,)
      .executeTakeFirst();

    expect(JSON.parse(row?.alternate_greetings ?? "null",),).toEqual(greetings,);
  });

  test("unauthenticated caller still gets 401 (guard sits behind auth)", async () => {
    const res = await appWithAuth(db, null,).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ lore: "world lore", contentVersion: 0, },),
      },),
    );

    expect(res.status,).toBe(401,);
  });

  test("owner with character.edit_own can update own actor (a)", async () => {
    const ver = await currentVersion(db, actorId,);
    const res = await appWithAuthRole(db, ownerId, "user",).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ description: "owner edit", contentVersion: ver, },),
      },),
    );

    expect(res.status,).toBe(200,);
  });

  test("non-owner without character.edit_any is denied (b)", async () => {
    const strangerId = uid();
    await insertUsers(db, "stranger", "Stranger", { id: strangerId, } as never,);
    const ver = await currentVersion(db, actorId,);
    const res = await appWithAuthRole(db, strangerId, "user",).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ description: "stranger edit", contentVersion: ver, },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("creator non-owner cannot edit another user's actor (c, no widening)", async () => {
    const creatorId = uid();
    await insertUsers(db, "creator", "Creator", { id: creatorId, } as never,);
    const ver = await currentVersion(db, actorId,);
    const res = await appWithAuthRole(db, creatorId, "creator",).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ description: "creator edit", contentVersion: ver, },),
      },),
    );

    expect(res.status,).toBe(403,);
  });
});
