// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * S1 alternate-greeting authoring: PUT /api/actors/:actorId persists the
 * array as JSON on the actor row and GET .../card exports it. Count and
 * per-greeting bounds come from the shared card-validator constraints.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { NsfwSection, } from "../../config/sections";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { cardRoutes, } from "./card";
import type { HandlerOpts, } from "./types";
import { updateRoutes, } from "./update";

/** NSFW fixture matching the sibling update suites. */
function makeConfig(): Config {
  return { nsfw: new NsfwSection({},), } as unknown as Config;
}

const BASE = "http://localhost";

let fixture: TestDb;
let db: Kysely<DB>;
let ownerId: string;
let actorId: string;

// One in-memory database per test: cap-rejection cases assert an untouched row.
beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
  ownerId = uid();
  await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
  actorId = uid();
  await insertActors(db, "Greeting Char", {
    id: actorId,
    actor_type: "npc",
    owner_id: ownerId,
    user_id: ownerId,
    visibility: "private",
    agent_type: "none",
    settings: "{}",
    row_version: 0,
  } as never,);
},);

afterEach(async () => {
  await fixture.sqlite.close();
},);

function app(): Elysia {
  return new Elysia({ name: "test-update-alt-greetings", },)
    .derive(() => ({ userId: ownerId, userRole: "user", }))
    .use(updateRoutes({ database: db, config: makeConfig(), } as HandlerOpts,),)
    .use(cardRoutes({ database: db, } as HandlerOpts,),) as unknown as Elysia;
}

async function putGreetings(greetings: unknown,): Promise<Response> {
  const row = await db
    .selectFrom("actors",)
    .select("row_version",)
    .where("id", "=", actorId,)
    .executeTakeFirstOrThrow();

  return app().handle(
    new Request(`${BASE}/api/actors/${actorId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ alternateGreetings: greetings, contentVersion: row.row_version, },),
    },),
  );
}

async function storedGreetings(): Promise<string | null> {
  const row = await db
    .selectFrom("actors",)
    .select("alternate_greetings",)
    .where("id", "=", actorId,)
    .executeTakeFirstOrThrow();

  return row.alternate_greetings;
}

describe("PUT /api/actors/:actorId — alternateGreetings", () => {
  test("persists greetings and exports them on the character card", async () => {
    const res = await putGreetings(["A", "B",],);
    expect(res.status,).toBe(200,);
    expect(await storedGreetings(),).toBe('["A","B"]',);

    const card = await app().handle(new Request(`${BASE}/api/actors/${actorId}/card`,),);
    expect(card.status,).toBe(200,);
    const body = await card.json() as { data: { alternate_greetings: string[] } };
    expect(body.data.alternate_greetings,).toEqual(["A", "B",],);
  });

  test("an empty array clears stored greetings", async () => {
    await db
      .updateTable("actors",)
      .set({ alternate_greetings: '["old"]', },)
      .where("id", "=", actorId,)
      .execute();

    const res = await putGreetings([],);
    expect(res.status,).toBe(200,);
    expect(await storedGreetings(),).toBe("[]",);
  });

  test("drops blank entries through the picker's shared normalizer", async () => {
    const res = await putGreetings(["A", "  ", "B",],);
    expect(res.status,).toBe(200,);
    expect(await storedGreetings(),).toBe('["A","B"]',);
  });

  test("rejects more than 10 greetings without writing the row", async () => {
    const res = await putGreetings(Array(11,).fill("x",),);
    expect(res.status,).toBe(422,);
    expect(await storedGreetings(),).toBeNull();
  });

  test("rejects a greeting longer than 5000 characters without writing the row", async () => {
    const res = await putGreetings(["x".repeat(5001,),],);
    expect(res.status,).toBe(422,);
    expect(await storedGreetings(),).toBeNull();
  });
});
