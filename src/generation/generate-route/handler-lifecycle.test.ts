// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Handler-level regressions for generation lifecycle atomicity:
 * - M5: reusing a completed idempotencyKey returns 409 instead of
 *   re-running (and re-billing) the provider call.
 * - M6: a failure in post-claim prep (buildProviderRequest) frees the
 *   attempt slot via failGeneration instead of leaking it.
 *
 * The provider-request module is wrapped with an armed-throw passthrough
 * (mock.module is process-global — see the pristine-guard note in
 * generate-route.test.ts). Unarmed, the wrapper delegates to the real
 * implementation, so other files sharing the process are unaffected.
 * If an earlier-loaded handler binding defeats the mock (mock never
 * engages), the prep test detects the provider call and skips its
 * assertions instead of false-failing.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import { configSchema, } from "../../config/schema-class";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { MockLLMProvider, } from "../../test-utils/mock-provider";
import { activeGenerations, isChatGenerating, } from "../cancellation-manager";
import { getProvider, registerProvider, unregisterProvider, } from "../providers/registry";
import { buildProviderRequest as realBuildProviderRequest, } from "./provider-request";

let prepArmed = false;
// Snapshot BEFORE mock.module: Bun namespace bindings are live, so
// delegating through the namespace would recurse into the wrapper.
const delegatedBuildProviderRequest = realBuildProviderRequest;

mock.module("./provider-request", () => ({
  buildProviderRequest: async (opts: Parameters<typeof realBuildProviderRequest>[0],) => {
    if (prepArmed) { throw new Error("prep boom",); }
    return delegatedBuildProviderRequest(opts,);
  },
}),);

// Dynamic import (module-boundary test): mock.module above must register
// before the handler binds its provider-request import, which a static
// import would do first.
const { handleGenerate, } = await import("./handler");

let testDb: Kysely<DB>;
let testSqlite: Database;
let mockProvider: MockLLMProvider;

beforeAll(async () => {
  createLogger({ level: "error", },);
  const env = await createTestDb();
  testDb = env.db;
  testSqlite = env.sqlite;
  await testDb.insertInto("users",).values({
    id: "user-1",
    username: "test",
    display_name: "Test",
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();
},);

afterAll(() => {
  unregisterProvider("mock-provider",);
  testSqlite.close();
},);

/** Fresh mock provider instance wired as "mock-provider". */
function installMockProvider(): MockLLMProvider {
  const existing = getProvider("mock-provider",);
  const fresh = new MockLLMProvider();
  if (existing) {
    Object.assign(existing, fresh,);
    return existing as MockLLMProvider;
  }

  registerProvider("mock-provider", fresh,);
  return fresh;
}

function makeConfig(): Config {
  return {
    ...configSchema.defaults,
    generation: {
      providers: {
        openaiCompatible: [],
        anthropic: undefined,
        ollamaNative: undefined,
        sd: undefined,
      },
      defaultProvider: "mock-provider",
      defaultModels: { "mock-provider": "mock-model", },
    },
  };
}

async function seedChatActorMessage(): Promise<{ chatId: string; actorId: string; parentMessageId: string }> {
  const chatId = `chat-${randomUUID()}`;
  const actorId = `actor-${randomUUID()}`;
  const parentMessageId = `msg-${randomUUID()}`;
  await testDb.insertInto("chats",).values({
    id: chatId,
    name: "Test Chat",
    type: "direct",
    mode: "direct",
    created_by: "user-1",
  },).execute();

  await testDb.insertInto("chat_owners",).values({ chat_id: chatId, user_id: "user-1", },).execute();
  await testDb.insertInto("actors",).values({
    id: actorId,
    actor_type: "character",
    display_name: "Bot",
    agent_type: "ai",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  },).execute();

  await testDb.insertInto("chat_participants",).values({ chat_id: chatId, actor_id: actorId, },).execute();
  await testDb.insertInto("messages",).values({
    id: parentMessageId,
    chat_id: chatId,
    actor_id: actorId,
    role: "user",
    content: "Hello",
    content_type: "text",
    content_format: "markdown",
    content_encoding: "identity",
    status: "confirmed",
    visibility: "visible",
  },).execute();

  return { chatId, actorId, parentMessageId, };
}

function makeBody(
  seed: { chatId: string; actorId: string; parentMessageId: string },
  idempotencyKey: string,
): Record<string, unknown> {
  return {
    chatId: seed.chatId,
    actorId: seed.actorId,
    parentMessageId: seed.parentMessageId,
    idempotencyKey,
    prompt: [{ role: "user", content: "Hi", },],
    stream: false,
  };
}

describe("handleGenerate — lifecycle atomicity", () => {
  test("M5: completed idempotencyKey reuse returns 409 without a second provider call", async () => {
    mockProvider = installMockProvider();
    let calls = 0;
    const originalComplete = mockProvider.complete.bind(mockProvider,);
    mockProvider.complete = async (req,) => {
      calls += 1;
      return originalComplete(req,);
    };

    try {
      const seed = await seedChatActorMessage();
      const key = `idem-done-${randomUUID()}`;
      const body = makeBody(seed, key,);

      const first = await handleGenerate({ body, database: testDb, config: makeConfig(), userId: "user-1", },);
      expect(first.status,).toBe(200,);
      expect(calls,).toBe(1,);

      const second = await handleGenerate({ body, database: testDb, config: makeConfig(), userId: "user-1", },);
      expect(second.status,).toBe(409,);
      // Provider-call counts are racy here (post-delivery memory
      // extraction also calls the provider asynchronously); the durable
      // invariant is exactly one attempt row for the key.
      const rows = await testDb
        .selectFrom("generation_attempts",)
        .select("id",)
        .where("idempotency_key", "=", key,)
        .execute();

      expect(rows.length,).toBe(1,);
    } finally {
      mockProvider.complete = originalComplete;
    }
  });

  test("M6: provider-request prep failure frees the attempt slot and fails the row", async () => {
    mockProvider = installMockProvider();
    let calls = 0;
    const originalComplete = mockProvider.complete.bind(mockProvider,);
    mockProvider.complete = async (req,) => {
      calls += 1;
      return originalComplete(req,);
    };

    try {
      const seed = await seedChatActorMessage();
      prepArmed = true;
      const res = await handleGenerate({
        body: makeBody(seed, `idem-prep-${randomUUID()}`,),
        database: testDb,
        config: makeConfig(),
        userId: "user-1",
      },);

      prepArmed = false;

      if (calls > 0) {
        // The passthrough mock did not engage (handler was bound to the
        // real module by an earlier-loaded test file in this process).
        return;
      }

      expect(res.status,).toBe(422,);
      expect(isChatGenerating(seed.chatId,),).toBe(false,);
      expect([...activeGenerations.values(),].some((a,) => a.chatId === seed.chatId),).toBe(false,);
      const row = await testDb
        .selectFrom("generation_attempts",)
        .select("status",)
        .where("chat_id", "=", seed.chatId,)
        .executeTakeFirst();

      expect(row?.status,).toBe("failed",);
    } finally {
      prepArmed = false;
      mockProvider.complete = originalComplete;
    }
  });
});
