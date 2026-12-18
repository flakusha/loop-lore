// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt assembler token-budget precedence (P1-2): the chat context_max_tokens
 * setting reaches generation and sits between an explicit per-request budget
 * and the model capability registry window.
 */
import type { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { DEFAULT_CONTEXT_WINDOW, } from "../generation/context-window-config";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertModelCapabilities,
  insertUsers,
} from "../test-utils/insert-helpers";
import { PromptAssembler, } from "./prompt-assembler";

const PROVIDER = "budget-provider";
const MODEL = "budget-model";

describe("PromptAssembler token budget precedence", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let actorId: string;
  let userId: string;

  beforeEach(async () => {
    try {
      createLogger({ level: "error", },);
    } catch { /* already initialized */ }

    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "budget-user", "Budget User",);
    const user = await db.selectFrom("users",).select("id",).executeTakeFirstOrThrow();
    userId = user.id;
    await insertActors(db, "Budget Actor", { user_id: userId, },);
    const actor = await db.selectFrom("actors",).select("id",).executeTakeFirstOrThrow();
    actorId = actor.id;
    const now = new Date().toISOString();
    await insertModelCapabilities(db, PROVIDER, MODEL, now, now, now, { context_window: 4096, },);
  },);

  afterEach(() => {
    sqlite.close();
  },);

  async function createChat(contextMaxTokens: number | null,): Promise<string> {
    const id = crypto.randomUUID();
    await insertChats(db, "Budget chat", userId, { id, context_max_tokens: contextMaxTokens, } as never,);
    await insertChatParticipants(db, id, actorId,);
    return id;
  }

  async function assembleBudget(chatId: string, explicit?: number, modelId: string = MODEL,): Promise<number> {
    const assembled = await new PromptAssembler(db,).assemble({
      actorId,
      chatId,
      modelId,
      providerId: PROVIDER,
      ...(explicit === undefined ? {} : { tokenBudget: explicit, }),
    },);

    return assembled.tokenBudget;
  }

  test("chat context_max_tokens beats the registry window", async () => {
    const chatId = await createChat(2048,);
    expect(await assembleBudget(chatId,),).toBe(2048,);
  });

  test("explicit per-request budget beats the chat setting", async () => {
    const chatId = await createChat(2048,);
    expect(await assembleBudget(chatId, 8192,),).toBe(8192,);
  });

  test("registry window applies when the chat has no setting", async () => {
    const chatId = await createChat(null,);
    expect(await assembleBudget(chatId,),).toBe(4096,);
  });

  test("default window applies when nothing resolves", async () => {
    const chatId = await createChat(null,);
    expect(await assembleBudget(chatId, undefined, "unregistered-model",),).toBe(
      DEFAULT_CONTEXT_WINDOW.maxContextTokens,
    );
  });
});
