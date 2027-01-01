// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The expand route resolves its token budget from the prompt config
 * (`prompt.memoryTokenBudget`, plus the `system_config` override) instead of
 * a hardcoded 1024-token cap. An explicit `?maxTokens=N` still wins.
 *
 * Resource contract: owns a private in-memory SQLite (`createTestDb()`), closed
 * in `afterAll`; the `system_config` override row is deleted in a `finally`; no
 * process globals are set (never `setTestDatabase`) — order-independent and
 * parallel-safe.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { estimateTokens, } from "../chat/token-utils";
import { PROMPT_DEFAULTS, PromptSection, } from "../config/sections/prompt";
import type { DB, } from "../db/schema";
import { storeMemories, } from "../memory/extraction-store";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../test-utils/insert-helpers";
import { actorMemoriesRoutes, } from "./actor-memories";

// TODO(env): bun-only — `bun:test` is Bun's test-runner API; add a node shim
// (node:test) when a node test target lands.

/** 400 chars ≈ 100 tokens per message. */
const MESSAGE_BODY = "m".repeat(400,);

/** Memory summary — 19 chars ≈ 5 tokens. */
const SUMMARY = "Budget chain summary";

/** Messages bound to the memory. */
const CHAIN_LENGTH = 20;

/** Tokens one message costs. */
const MESSAGE_TOKENS = estimateTokens(MESSAGE_BODY,);

/**
 * @param cap - token budget
 * @returns the messages admitted under that budget
 */
function admittedFor(cap: number,): number {
  return Math.min(CHAIN_LENGTH, Math.floor((cap - estimateTokens(SUMMARY,)) / MESSAGE_TOKENS,),);
}

/**
 * @param db
 * @param userId
 * @param memoryTokenBudget - configured prompt budget; undefined for the default
 */
function makeApp(db: Kysely<DB>, userId: string, memoryTokenBudget?: number,) {
  const app = new Elysia({ name: "test-actor-memories-budget", },);
  app.derive(() => ({ userId, }));

  const config = memoryTokenBudget === undefined
    ? {}
    : { prompt: new PromptSection({ memoryTokenBudget, },), };

  return app.use(actorMemoriesRoutes({ database: db, config: config as never, },),);
}

describe("actor memories expand budget", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let memoryId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "budget-user", "Budget User", { id: "user-budget", } as never,);
    await insertChats(db, "Budget Chat", "user-budget", { id: "chat-budget", } as never,);
    await insertActors(db, "Budget Actor", {
      id: "user-budget",
      actor_type: "user",
      user_id: "user-budget",
    } as never,);

    const ids: string[] = [];
    for (let i = 0; i < CHAIN_LENGTH; i++) {
      const id = `msg-budget-${i}`;
      ids.push(id,);
      await insertMessages(
        db,
        "chat-budget",
        "user-budget",
        "user",
        MESSAGE_BODY,
        { id, created_at: `2026-01-01T00:00:${String(i,).padStart(2, "0",)}Z`, } as never,
      );
    }

    await storeMemories(db, "user-budget", "chat-budget", [
      {
        content: SUMMARY,
        memoryType: "episodic",
        confidence: 0.9,
        importance: 1,
        keywords: [],
      },
    ], { sourceMessageIds: ids, sourceChatIds: ["chat-budget",], },);

    const row = await db
      .selectFrom("actor_memories",)
      .select("id",)
      .where("actor_id", "=", "user-budget",)
      .executeTakeFirstOrThrow();

    memoryId = row.id;
  },);

  afterAll(() => sqlite.close());

  /**
   * @param app - mounted app
   * @param query - query string appended to the expand URL
   */
  async function expand(app: Elysia, query = "",) {
    const res = await app.handle(
      new Request(`http://localhost/api/actors/user-budget/memories/${memoryId}/expand${query}`,),
    );

    expect(res.status,).toBe(200,);
    return await res.json() as { summary: string; messages: { id: string }[]; truncated: boolean };
  }

  it("expands within the configured prompt budget", async () => {
    const body = await expand(makeApp(db, "user-budget", 400,),);
    expect(body.messages,).toHaveLength(admittedFor(400,),);
    expect(body.truncated,).toBe(true,);
  });

  it("falls back to the config default budget", async () => {
    const body = await expand(makeApp(db, "user-budget",),);
    expect(body.messages,).toHaveLength(admittedFor(PROMPT_DEFAULTS.memoryTokenBudget,),);
  });

  it("an explicit maxTokens wins over the configured budget", async () => {
    const body = await expand(makeApp(db, "user-budget", 400,), "?maxTokens=200",);
    expect(body.messages,).toHaveLength(admittedFor(200,),);
  });

  it("a hostile maxTokens value cannot steer the budget", async () => {
    // %27 OR 1=1-- - a SQL-shaped value must not reach the budget or the query.
    const body = await expand(makeApp(db, "user-budget", 400,), "?maxTokens=%27%20OR%201%3D1--",);
    expect(body.messages,).toHaveLength(admittedFor(400,),);
  });

  it("the system_config override wins over the config value", async () => {
    await db
      .insertInto("system_config",)
      .values({
        key: "memory_token_budget",
        value: "300",
        description: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },)
      .execute();

    try {
      const body = await expand(makeApp(db, "user-budget", 400,),);
      expect(body.messages,).toHaveLength(admittedFor(300,),);
    } finally {
      await db.deleteFrom("system_config",).where("key", "=", "memory_token_budget",).execute();
    }
  });
});
