// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { initAgeGate, } from "../../age-gate/controller";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { AgeGateMode, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { recordNsfwConsent, } from "../../middleware/nsfw-gate/consent-ledger";
import { createTestDb, resetTestDb, } from "../../test-utils/create-test-db";
import { insertChatOwners, } from "../../test-utils/insert-helpers";
import { narrativeRoutes, } from "./narrative";

let testDb: Kysely<DB>;
let testSqlite: Database;

const USER = "user-narrative-gate";
const CHAT = "chat-narrative-gate";
const SECTION = "section-narrative-gate";
const config = createConfigSchema().defaults as Config;

function makeApp(userId: string,): Elysia {
  const app = new Elysia({ name: "test-narrative-gate", },);
  app.derive(() => ({ userId, userRole: "user", }));
  return app.use(narrativeRoutes({ database: testDb, config, }, "/api",),) as unknown as Elysia;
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
    { id: USER, username: "n", display_name: "N", role: "user", status: "active", settings: "{}", },
  ).execute();

  await testDb.insertInto("actors",).values({
    id: USER,
    actor_type: "user",
    display_name: "N",
    agent_type: "none",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  },).execute();

  await testDb.insertInto("chats",).values({
    id: CHAT,
    name: "Narrative Gate Chat",
    type: "direct",
    mode: "direct",
    created_by: USER,
  },).execute();

  // post-cutover owner predicate: a chat_owners row, not chat_participants.
  await insertChatOwners(testDb, CHAT, USER,);

  await testDb.insertInto("chat_participants",).values({
    chat_id: CHAT,
    actor_id: USER,
    role_in_chat: "owner",
  },).execute();

  await testDb.insertInto("chat_sections",).values({
    id: SECTION,
    chat_id: CHAT,
    label: "Act 1",
    sort_index: 0,
  },).execute();
},);

describe("chat-sections narrativeRoutes - age gate", () => {
  test("DENIES an unpassed minor with 403 and ALLOWS an adult who passed", async () => {
    const app = makeApp(USER,);
    const makeReq = () =>
      new Request(`http://localhost/api/chats/${CHAT}/sections/${SECTION}/narrative`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ text: "The party rides north.", },),
      },);

    initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);
    try {
      const denied = await app.handle(makeReq(),);
      expect(denied.status,).toBe(403,);
      const deniedBody = await denied.json() as { error: string };
      expect(deniedBody.error,).toBe("Age gate not passed",);

      await testDb.updateTable("users",)
        .set({ birth_date: "2000-01-01", age_gate_accepted_at: "2024-06-01T12:00:00.000Z", },)
        .where("id", "=", USER,)
        .execute();

      const allowed = await app.handle(makeReq(),);
      expect(allowed.status,).toBe(200,);
    } finally {
      initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
    }
  });

  test("NSFW consent gate DENIES missing consent with 403 and ALLOWS after consent", async () => {
    const nsfwConfig = createConfigSchema().defaults as Config;
    nsfwConfig.nsfw.allowNsfw = true;
    nsfwConfig.nsfw.consentRequired = true;
    const app = new Elysia({ name: "test-narrative-nsfw", },)
      .derive(() => ({ userId: USER, userRole: "user", }))
      .use(narrativeRoutes({ database: testDb, config: nsfwConfig, }, "/api",),) as unknown as Elysia;

    await testDb.updateTable("users",)
      .set({ birth_date: "1990-01-01", age_gate_accepted_at: "2024-01-01T00:00:00.000Z", },)
      .where("id", "=", USER,)
      .execute();

    await testDb.updateTable("actors",)
      .set({ content_rating: "nsfw_mild", },)
      .where("id", "=", USER,)
      .execute();

    const makeReq = () =>
      new Request(`http://localhost/api/chats/${CHAT}/sections/${SECTION}/narrative`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ text: "The party rides north.", },),
      },);

    const denied = await app.handle(makeReq(),);
    expect(denied.status,).toBe(403,);
    const deniedBody = await denied.json() as { code?: string; error?: string };
    expect(deniedBody.code,).toBe("consent_required",);
    expect(deniedBody.error,).toBe("NSFW access denied: consent_required",);

    await recordNsfwConsent({ database: testDb, chatId: CHAT, userId: USER, action: "given", },);

    const allowed = await app.handle(makeReq(),);
    expect(allowed.status,).toBe(200,);
  });
});
