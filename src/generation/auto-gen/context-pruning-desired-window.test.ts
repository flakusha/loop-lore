// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Desired context window regressions (TASK-desired-context-window-...):
 * a 128K model is no longer capped at 32K, an explicit 4096 cap prunes
 * earlier, and promoted rows are persisted once with ownership enforced.
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import {
  checkAndPruneContext,
  resolveDesiredContextTokens,
} from "./context-pruning";

async function fixture(slug: string,) {
  const { db, sqlite, } = await createTestDb();
  const userId = await insertUsers(db, slug, "Context User",);
  const actorId = await insertActors(db, `${slug}-actor`, {
    user_id: userId,
    owner_id: userId,
  },);

  const chatId = await insertChats(db, `${slug} chat`, userId,);
  await insertChatParticipants(db, chatId, actorId,);
  return { actorId, chatId, db, sqlite, userId, };
}

async function registerModel(
  db: Kysely<DB>,
  provider: string,
  model: string,
  contextWindow: number,
): Promise<void> {
  const now = new Date().toISOString();
  await db.insertInto("model_capabilities",).values({
    id: `${provider}-${model}`,
    provider_id: provider,
    model_id: model,
    context_window: contextWindow,
    max_output: null,
    supports_tools: null,
    supports_vision: null,
    supports_thinking: null,
    modalities: null,
    param_size: null,
    owned_by: null,
    notes: null,
    last_seen: now,
    created_at: now,
    updated_at: now,
    native_locale: null,
  },).execute();
}

async function hiddenCount(db: Kysely<DB>, chatId: string,): Promise<number> {
  const rows = await db
    .selectFrom("messages",)
    .select("id",)
    .where("chat_id", "=", chatId,)
    .where("visibility", "=", "auto_hidden",)
    .execute();

  return rows.length;
}

function initLogger(): void {
  try {
    createLogger({ level: "error", },);
  } catch { /* already initialized */ }
}

describe("resolveDesiredContextTokens", () => {
  test("min(configured desired, model max), with 32K when both are unknown", () => {
    expect(resolveDesiredContextTokens(128_000,),).toBe(128_000,);
    expect(resolveDesiredContextTokens(null,),).toBe(32_000,);
    expect(resolveDesiredContextTokens(128_000, 4096,),).toBe(4096,);
    expect(resolveDesiredContextTokens(128_000, 256_000,),).toBe(128_000,);
    expect(resolveDesiredContextTokens(null, 4096,),).toBe(4096,);
    expect(resolveDesiredContextTokens(128_000, 0,),).toBe(128_000,);
    expect(resolveDesiredContextTokens(128_000, Number.NaN,),).toBe(128_000,);
  });
});

describe("checkAndPruneContext — desired window", () => {
  test("128K model is not pruned at a 32K-equivalent token count", async () => {
    initLogger();
    const f = await fixture("window-128k",);
    try {
      await registerModel(f.db, "cw-provider", "cw-128k", 128_000,);
      for (let i = 0; i < 4; i++) {
        await insertMessages(f.db, f.chatId, f.actorId, "user", `short-${i}`, {
          token_count_total: 20_000,
          provider: "cw-provider",
          model_id: "cw-128k",
        },);
      }

      // 80K tokens: critical against 32K, only warning against 128K.
      expect(await checkAndPruneContext({ database: f.db, chatId: f.chatId, },),).toBe(false,);
      expect(await hiddenCount(f.db, f.chatId,),).toBe(0,);
    } finally {
      f.sqlite.close();
    }
  });

  test("desired 4096 trips pruning earlier than a 128K model window", async () => {
    initLogger();
    const f = await fixture("window-4096",);
    const content = `${"x".repeat(20_000,)}-lore decide fear castle`;
    try {
      await registerModel(f.db, "cw-provider", "cw-4096", 128_000,);
      for (let i = 0; i < 6; i++) {
        await insertMessages(f.db, f.chatId, f.actorId, "user", content, {
          id: `desired-${i}`,
          token_count_total: 5000,
          provider: "cw-provider",
          model_id: "cw-4096",
        },);
      }

      // 30K tokens is healthy against 128K but imminent against 4096.
      expect(await checkAndPruneContext({ database: f.db, chatId: f.chatId, },),).toBe(false,);
      expect(await hiddenCount(f.db, f.chatId,),).toBe(0,);

      expect(
        await checkAndPruneContext({
          database: f.db,
          chatId: f.chatId,
          recommendedContextTokens: 4096,
        },),
      ).toBe(true,);

      expect(await hiddenCount(f.db, f.chatId,),).toBeGreaterThan(0,);
    } finally {
      f.sqlite.close();
    }
  });

  test("promoted rows are deduped and non-participants never get memories", async () => {
    initLogger();
    const f = await fixture("promotion-dedup",);
    const outsiderUserId = await insertUsers(f.db, "promotion-outsider", "Outsider",);
    const outsiderId = await insertActors(f.db, "promotion-outsider-actor", {
      user_id: outsiderUserId,
      owner_id: outsiderUserId,
    },);

    const content = `${"x".repeat(24_000,)}-lore decide fear castle`;
    try {
      for (let i = 0; i < 4; i++) {
        await insertMessages(f.db, f.chatId, f.actorId, "user", content, {
          id: `dedup-${i}`,
          token_count_total: 24_000,
        },);
      }

      await insertMessages(f.db, f.chatId, outsiderId, "user", content, {
        id: "dedup-outsider",
        token_count_total: 24_000,
      },);

      expect(await checkAndPruneContext({ database: f.db, chatId: f.chatId, },),).toBe(true,);
      expect(await checkAndPruneContext({ database: f.db, chatId: f.chatId, },),).toBe(true,);

      const participantMemories = await f.db
        .selectFrom("actor_memories",)
        .select("id",)
        .where("actor_id", "=", f.actorId,)
        .execute();

      expect(participantMemories.length,).toBe(1,);

      const outsiderMemories = await f.db
        .selectFrom("actor_memories",)
        .select("id",)
        .where("actor_id", "=", outsiderId,)
        .execute();

      expect(outsiderMemories.length,).toBe(0,);
    } finally {
      f.sqlite.close();
    }
  });

  test("quiet chats stay untouched even with an explicit desired window", async () => {
    initLogger();
    const f = await fixture("quiet-chat",);
    try {
      for (let i = 0; i < 2; i++) {
        await insertMessages(f.db, f.chatId, f.actorId, "user", `quiet-${i}`, {
          token_count_total: 100,
        },);
      }

      expect(
        await checkAndPruneContext({
          database: f.db,
          chatId: f.chatId,
          recommendedContextTokens: 4096,
        },),
      ).toBe(false,);

      expect(await hiddenCount(f.db, f.chatId,),).toBe(0,);

      const memories = await f.db
        .selectFrom("actor_memories",)
        .select("id",)
        .execute();

      expect(memories.length,).toBe(0,);
    } finally {
      f.sqlite.close();
    }
  });
});
