// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { initAgeGate, } from "../../age-gate/controller";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { AgeGateMode, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { recordNsfwConsent, } from "../../middleware/nsfw-gate/consent-ledger";
import { createTestDb, resetTestDb, } from "../../test-utils/create-test-db";
import { handleRegenerate, } from "./regenerate";

let testDb: Kysely<DB>;
let testSqlite: Database;

const USER = "user-regen-gate";
const CHAT = "chat-regen-gate";
const config = createConfigSchema().defaults as Config;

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
    { id: USER, username: "r", display_name: "R", role: "user", status: "active", settings: "{}", },
  ).execute();

  await testDb.insertInto("actors",).values({
    id: USER,
    actor_type: "user",
    display_name: "R",
    agent_type: "none",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  },).execute();

  await testDb.insertInto("chats",).values({
    id: CHAT,
    name: "Regen Gate Chat",
    type: "direct",
    mode: "direct",
    created_by: USER,
  },).execute();

  await testDb.insertInto("chat_participants",).values({
    chat_id: CHAT,
    actor_id: USER,
    role_in_chat: "owner",
  },).execute();
},);

describe("handleRegenerate - age gate", () => {
  test("DENIES an unpassed minor with 403 and ALLOWS an adult who passed", async () => {
    initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);
    try {
      const denied = await handleRegenerate(
        { chatId: CHAT, },
        testDb,
        { userId: USER, userRole: "user", },
        config,
      );

      expect(denied.status,).toBe(403,);
      const deniedBody = await denied.json() as { error: string };
      expect(deniedBody.error,).toBe("Age gate not passed",);

      await testDb.updateTable("users",)
        .set({ birth_date: "2000-01-01", age_gate_accepted_at: "2024-06-01T12:00:00.000Z", },)
        .where("id", "=", USER,)
        .execute();

      const allowed = await handleRegenerate(
        { chatId: CHAT, },
        testDb,
        { userId: USER, userRole: "user", },
        config,
      );

      expect(allowed.status,).toBe(200,);
    } finally {
      initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
    }
  });

  test("NSFW consent gate DENIES missing consent for NSFW character actor with 403 and ALLOWS after consent", async () => {
    const nsfwConfig = createConfigSchema().defaults as Config;
    nsfwConfig.nsfw.allowNsfw = true;
    nsfwConfig.nsfw.consentRequired = true;
    const charActorId = "char-regen-nsfw";

    await testDb.updateTable("users",)
      .set({ birth_date: "1990-01-01", age_gate_accepted_at: "2024-01-01T00:00:00.000Z", },)
      .where("id", "=", USER,)
      .execute();

    await testDb.insertInto("actors",).values({
      id: charActorId,
      actor_type: "character",
      display_name: "NSFW Char",
      agent_type: "ai",
      content_rating: "nsfw_mild",
      settings: "{}",
      row_version: 0,
      import_spec: "{}",
    },).execute();

    await testDb.insertInto("chat_participants",).values({
      chat_id: CHAT,
      actor_id: charActorId,
      role_in_chat: "member",
    },).execute();

    // Second, SFW character participant: the chat-actors gate must refuse on
    // the NSFW character alone (group chats do not hide behind one SFW peer).
    await testDb.insertInto("actors",).values({
      id: "char-regen-sfw",
      actor_type: "character",
      display_name: "SFW Char",
      agent_type: "ai",
      content_rating: "sfw",
      settings: "{}",
      row_version: 0,
      import_spec: "{}",
    },).execute();

    await testDb.insertInto("chat_participants",).values({
      chat_id: CHAT,
      actor_id: "char-regen-sfw",
      role_in_chat: "member",
    },).execute();

    const denied = await handleRegenerate(
      { chatId: CHAT, },
      testDb,
      { userId: USER, userRole: "user", },
      nsfwConfig,
    );

    expect(denied.status,).toBe(403,);
    const deniedBody = await denied.json() as { code?: string; error?: string };
    expect(deniedBody.code,).toBe("consent_required",);
    expect(deniedBody.error,).toBe("NSFW access denied: consent_required",);

    await recordNsfwConsent({ database: testDb, chatId: CHAT, userId: USER, action: "given", },);

    const allowed = await handleRegenerate(
      { chatId: CHAT, },
      testDb,
      { userId: USER, userRole: "user", },
      nsfwConfig,
    );

    expect(allowed.status,).toBe(200,);
  });
});
