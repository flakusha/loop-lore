// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-actor pin write path on PUT /api/actors/:actorId (autorouting
 * Item 7): `actorPin` merges into actors.settings; trimmed values set
 * the pin halves, null/blank clears them.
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

function makeConfig(): Config {
  return { nsfw: new NsfwSection({},), } as unknown as Config;
}

const BASE = "http://localhost";

function appWithAuth(db: Kysely<DB>, userId: string,): Elysia {
  return new Elysia({ name: "test-update-actor-pin", },)
    .derive(() => ({ userId, userRole: "user", }))
    .use(updateRoutes({ database: db, config: makeConfig(), } as HandlerOpts,),) as unknown as Elysia;
}

async function currentVersion(db: Kysely<DB>, id: string,): Promise<number> {
  const row = await db.selectFrom("actors",).select("row_version",).where("id", "=", id,).executeTakeFirst();
  if (!row) { throw new Error(`actor ${id} missing`,); }
  return row.row_version;
}

async function currentSettings(db: Kysely<DB>, id: string,): Promise<Record<string, unknown>> {
  const row = await db.selectFrom("actors",).select("settings",).where("id", "=", id,).executeTakeFirst();
  if (!row) { throw new Error(`actor ${id} missing`,); }
  return JSON.parse(row.settings ?? "{}",) as Record<string, unknown>;
}

async function putActorPin(
  db: Kysely<DB>,
  ownerId: string,
  actorId: string,
  actorPin: unknown,
): Promise<Response> {
  return appWithAuth(db, ownerId,).handle(
    new Request(`${BASE}/api/actors/${actorId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ actorPin, contentVersion: await currentVersion(db, actorId,), },),
    },),
  );
}

describe("PUT /api/actors/:actorId — actorPin write path", () => {
  let db: Kysely<DB>;
  let sqlite: Awaited<ReturnType<typeof createTestDb>>["sqlite"];
  let ownerId: string;
  let actorId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    ownerId = uid();
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    actorId = uid();
    await insertActors(db, "Pin Char", {
      id: actorId,
      actor_type: "npc",
      owner_id: ownerId,
      agent_type: "none",
      settings: JSON.stringify({ tags: ["x",], provider: "old-p", model: "old-m", modelId: "legacy-m", },),
      row_version: 0,
    } as never,);
  },);

  afterAll(async () => {
    await sqlite.close();
  },);

  test("trimmed pin values replace the pin halves and prune modelId, preserving other settings", async () => {
    const res = await putActorPin(db, ownerId, actorId, { provider: " pin-p ", model: "pin-m", },);
    expect(res.status,).toBe(200,);
    expect(await currentSettings(db, actorId,),).toEqual({ tags: ["x",], provider: "pin-p", model: "pin-m", },);
  });

  test("null/blank pin halves clear the stored pin (falls through to chat/Auto)", async () => {
    const res = await putActorPin(db, ownerId, actorId, { provider: null, model: "  ", },);
    expect(res.status,).toBe(200,);
    expect(await currentSettings(db, actorId,),).toEqual({ tags: ["x",], },);
  });

  test("a partial pin (provider only) leaves the model half untouched then cleared", async () => {
    const set = await putActorPin(db, ownerId, actorId, { provider: "only-p", model: "only-m", },);
    expect(set.status,).toBe(200,);
    const res = await putActorPin(db, ownerId, actorId, { provider: "new-p", },);
    expect(res.status,).toBe(200,);
    expect(await currentSettings(db, actorId,),).toEqual({ tags: ["x",], provider: "new-p", model: "only-m", },);
  });

  test("omitting actorPin leaves actors.settings untouched", async () => {
    const before = await currentSettings(db, actorId,);
    const res = await appWithAuth(db, ownerId,).handle(
      new Request(`${BASE}/api/actors/${actorId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ displayName: "Renamed Pin Char", contentVersion: await currentVersion(db, actorId,), },),
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await currentSettings(db, actorId,),).toEqual(before,);
  });
});
