// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, resetTestDb, } from "../../test-utils/create-test-db";
import { insertChatOwners, } from "../../test-utils/insert-helpers";
import { reorderRoutes, } from "./reorder";

let testDb: Kysely<DB>;
let testSqlite: Database;

const USER = "user-reorder";
const CHAT = "chat-reorder";
const config = createConfigSchema().defaults as Config;

function makeApp(userId: string,): Elysia {
  const app = new Elysia({ name: "test-reorder", },);
  app.derive(() => ({ userId, userRole: "user", }));
  return app.use(reorderRoutes({ database: testDb, config, }, "/api",),) as unknown as Elysia;
}

beforeAll(async () => {
  const env = await createTestDb();
  testDb = env.db;
  testSqlite = env.sqlite;
  createLogger({ level: "error", },);
},);

afterAll(() => {
  testSqlite.close();
},);

beforeEach(async () => {
  resetTestDb(testSqlite,);
  await testDb.insertInto("users",).values(
    { id: USER, username: "u", display_name: "U", role: "user", status: "active", settings: "{}", },
  ).execute();

  await testDb.insertInto("actors",).values({
    id: USER,
    actor_type: "user",
    display_name: "U",
    agent_type: "none",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  },).execute();

  await testDb.insertInto("chats",).values({
    id: CHAT,
    name: "C",
    type: "direct",
    mode: "direct",
    created_by: USER,
  },).execute();

  await insertChatOwners(testDb, CHAT, USER,);
  await testDb.insertInto("chat_participants",).values({
    chat_id: CHAT,
    actor_id: USER,
    role_in_chat: "owner",
  },).execute();

  await Promise.all(["s1", "s2", "s3",].map((id, i,) =>
    testDb.insertInto("chat_sections",).values({
      id,
      chat_id: CHAT,
      label: id,
      sort_index: i + 1,
    },).execute()
  ),);
},);

describe("chat sections reorder", () => {
  test("rejects partial list (would corrupt sort order)", async () => {
    const app = makeApp(USER,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${CHAT}/sections/reorder`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ sectionIds: ["s1", "s2",], },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("rejects duplicate ids", async () => {
    const app = makeApp(USER,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${CHAT}/sections/reorder`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ sectionIds: ["s1", "s1", "s2",], },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("accepts complete unique permutation", async () => {
    const app = makeApp(USER,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${CHAT}/sections/reorder`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ sectionIds: ["s3", "s1", "s2",], },),
      },),
    );

    expect(res.status,).toBe(200,);
    const rows = await testDb.selectFrom("chat_sections",).select(["id", "sort_index",],).where("chat_id", "=", CHAT,)
      .orderBy("sort_index", "asc",).execute();

    expect(rows.map((r,) => r.id),).toEqual(["s3", "s1", "s2",],);
  });
});
