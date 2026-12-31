// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { initAgeGate, } from "../../age-gate/controller";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { AgeGateMode, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { recordNsfwConsent, } from "../../middleware/nsfw-gate/consent-ledger";
import { createTestDb, resetTestDb, } from "../../test-utils/create-test-db";
import type { GenerateRequest, } from "./types";
import { validateGenerateRequest, } from "./validate";

let testDb: Kysely<DB>;
let testSqlite: Database;

const USER = "user-gen-gates";
const ACTOR = "actor-gen-gates";
const CHAT = "chat-gen-gates";

const testConfig = createConfigSchema().defaults as Config;

function makeInput(overrides?: Partial<GenerateRequest>,): GenerateRequest {
  return {
    chatId: CHAT,
    parentMessageId: randomUUID(),
    actorId: ACTOR,
    idempotencyKey: randomUUID(),
    ...overrides,
  } as GenerateRequest;
}

function makeNsfwConfig(): Config {
  const cfg = createConfigSchema().defaults as Config;
  cfg.nsfw.allowNsfw = true;
  cfg.nsfw.consentRequired = true;
  return cfg;
}

beforeAll(async () => {
  const env = await createTestDb();
  testDb = env.db;
  testSqlite = env.sqlite;
  createLogger({ level: "error", },);
},);

afterAll(() => {
  initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
  testSqlite.close();
},);

beforeEach(async () => {
  resetTestDb(testSqlite,);

  await testDb.insertInto("users",).values(
    { id: USER, username: "g", display_name: "G", role: "user", status: "active", settings: "{}", },
  ).execute();

  await testDb.insertInto("actors",).values([
    {
      id: USER,
      actor_type: "user",
      display_name: "G",
      agent_type: "none",
      content_rating: "sfw",
      settings: "{}",
      row_version: 0,
      import_spec: "{}",
    },
    {
      id: ACTOR,
      actor_type: "character",
      display_name: "Char",
      agent_type: "ai",
      content_rating: "sfw",
      settings: "{}",
      row_version: 0,
      import_spec: "{}",
    },
  ],).execute();

  await testDb.insertInto("chats",).values({
    id: CHAT,
    name: "Gates Chat",
    type: "direct",
    mode: "direct",
    created_by: USER,
  },).execute();

  await testDb.insertInto("chat_participants",).values([
    { chat_id: CHAT, actor_id: USER, role_in_chat: "owner", },
    { chat_id: CHAT, actor_id: ACTOR, role_in_chat: "member", },
  ],).execute();
},);

describe("validateGenerateRequest - age & NSFW consent gates", () => {
  test("age gate DENIES unpassed minor with 403 and ALLOWS passed adult", async () => {
    initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);
    try {
      const denied = await validateGenerateRequest({
        input: makeInput(),
        database: testDb,
        userId: USER,
        config: testConfig,
      },);

      expect(denied,).not.toBeNull();
      expect(denied!.status,).toBe(403,);
      const deniedBody = await denied!.json() as { error: string };
      expect(deniedBody.error,).toBe("Age gate not passed",);

      await testDb.updateTable("users",)
        .set({ birth_date: "2000-01-01", age_gate_accepted_at: "2024-06-01T12:00:00.000Z", },)
        .where("id", "=", USER,)
        .execute();

      const allowed = await validateGenerateRequest({
        input: makeInput(),
        database: testDb,
        userId: USER,
        config: testConfig,
      },);

      expect(allowed,).toBeNull();
    } finally {
      initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
    }
  });

  test("NSFW consent gate DENIES missing consent with 403 and ALLOWS after consent", async () => {
    const config = makeNsfwConfig();
    await testDb.updateTable("actors",)
      .set({ content_rating: "nsfw_mild", },)
      .where("id", "=", ACTOR,)
      .execute();

    await testDb.updateTable("users",)
      .set({ birth_date: "1990-01-01", age_gate_accepted_at: "2024-01-01T00:00:00.000Z", },)
      .where("id", "=", USER,)
      .execute();

    const denied = await validateGenerateRequest({
      input: makeInput(),
      database: testDb,
      config,
      userId: USER,
    },);

    expect(denied,).not.toBeNull();
    expect(denied!.status,).toBe(403,);
    const deniedBody = await denied!.json() as { code?: string; error?: string };
    expect(deniedBody.code,).toBe("consent_required",);
    expect(deniedBody.error,).toBe("NSFW access denied: consent_required",);

    await recordNsfwConsent({ database: testDb, chatId: CHAT, userId: USER, action: "given", },);

    const allowed = await validateGenerateRequest({
      input: makeInput(),
      database: testDb,
      config,
      userId: USER,
    },);

    expect(allowed,).toBeNull();
  });

  test("rejects non-boolean spoilerFree and accepts boolean", async () => {
    const rejected = await validateGenerateRequest({
      input: makeInput({ spoilerFree: "yes" as never, },),
      database: testDb,
      userId: USER,
      config: testConfig,
    },);

    expect(rejected,).not.toBeNull();
    expect(rejected!.status,).toBe(400,);
    expect((await rejected!.json() as { error: string }).error,).toBe("spoilerFree must be a boolean",);

    const allowed = await validateGenerateRequest({
      input: makeInput({ spoilerFree: true, },),
      database: testDb,
      userId: USER,
      config: testConfig,
    },);

    expect(allowed,).toBeNull();
  });
});
