// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for storeMessage (src/generation/auto-gen/store-message.ts).
 *
 * Covers:
 * - Happy path without parent: row persisted, swipe_index null, no transform.
 * - With parentMessageId: swipe index computed as max+1.
 * - Swipe UNIQUE race: a one-shot trigger aborts the first INSERT with a
 *   swipe-UNIQUE-style error; storeMessage must bump the candidate and
 *   retry inside the same transaction, then succeed.
 * - Non-UNIQUE errors (FK violation on a missing parent) are rethrown.
 *
 * Parallel-safe: fresh in-memory DB per test, unique ids, no ordering
 * dependence. The race trigger is created/dropped inside the test DB only
 * (no migration mutation).
 */
import type { Database, } from "bun:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { encryptAtRest, getChatEncryptionLevel, getSmk, initSmk, SmkMissingError, } from "../../crypto";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { TOOL_CATALOG_HASH, TOOL_CATALOG_VERSION, } from "../../harness/tool-catalog";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { layerTraceFromAssembly, repetitionRate, } from "../quality";
import type { GenDeps, } from "./deps";
import { storeMessage, type StoreMessageOpts, } from "./store-message";

// storeMessage's non-fatal post-store hooks (game-state extraction, NPC
// movement indicators) log via the module logger, which throws before init —
// create a quiet one up front.
beforeAll(() => {
  createLogger({ level: "error", },);
},);

/**
 * GenDeps stub: no encryption (getSmk → null), pass-through encryptAtRest.
 */
function makeDeps(): GenDeps {
  return {
    getSmk: () => null,
    getChatEncryptionLevel: async () => "none" as never,
    encryptAtRest: async (opts: { plaintext: string },) => ({
      storedContent: opts.plaintext,
      keyId: null,
      wasEncrypted: false,
    }),
  } as unknown as GenDeps;
}

function makeOpts(db: Kysely<DB>, overrides: Partial<StoreMessageOpts>,): StoreMessageOpts {
  return {
    d: makeDeps(),
    database: db,
    config: {
      encryption: { compressThreshold: 1, compressAlgorithm: "gzip", },
    } as unknown as Config,
    chatId: "chat-1",
    actorId: "actor-1",
    parentMessageId: null,
    content: "hello world",
    resolved: { resolvedModel: "test-model", resolvedProviderName: "test-provider", },
    tokenUsage: { promptTokens: 1, completionTokens: 2, totalTokens: 3, },
    dominantEmotion: undefined,
    thinking: undefined,
    finishReason: "stop",
    latencyMs: 0,
    ...overrides,
  };
}

describe("storeMessage", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeEach(async () => {
    const created = await createTestDb();
    db = created.db;
    sqlite = created.sqlite;
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  async function seedChat(chatId: string,): Promise<void> {
    const userId = await insertUsers(db, `u-${chatId}`, "User", { id: `user-${chatId}`, },);
    await insertActors(db, "Actor", { id: `actor-${chatId}`, user_id: userId, },);
    await insertChats(db, "Chat", userId, { id: chatId, },);
  }

  test("a standard-tier chat refuses a plaintext write when the SMK is missing: no row", async () => {
    await initSmk({ required: false, compressThreshold: 1, compressAlgorithm: "gzip", },);
    const userId = await insertUsers(db, "u-sealed", "User", { id: "user-sealed", },);
    await insertActors(db, "Actor", { id: "actor-sealed", user_id: userId, },);
    await insertChats(db, "Sealed", userId, { id: "chat-sealed", encryption_level: "standard", },);
    const countRows = async (): Promise<number> =>
      (await db.selectFrom("messages",).select("id",).where("chat_id", "=", "chat-sealed",).execute()).length;

    expect(await countRows(),).toBe(0,);
    await expect(
      storeMessage(
        makeOpts(db, {
          d: { ...makeDeps(), getSmk, getChatEncryptionLevel, encryptAtRest, } as unknown as GenDeps,
          chatId: "chat-sealed",
          actorId: "actor-sealed",
        },),
      ),
    ).rejects.toBeInstanceOf(SmkMissingError,);

    expect(await countRows(),).toBe(0,);
  });

  test("happy path without parent persists message with null swipe index", async () => {
    await seedChat("chat-1",);

    // Repeated trigram so the recorded repetition rate is non-zero.
    const content = "the cat sat the cat sat the cat sat and more";
    const result = await storeMessage(
      makeOpts(db, {
        chatId: "chat-1",
        actorId: "actor-chat-1",
        content,
        latencyMs: 1000,
        tokenUsage: { promptTokens: 10, completionTokens: 1000, totalTokens: 1010, },
      },),
    );

    expect(result.transformed,).toBe(false,);
    const row = await db
      .selectFrom("messages",)
      .selectAll()
      .where("id", "=", result.messageId,)
      .executeTakeFirstOrThrow();

    expect(row.content,).toBe(content,);
    expect(row.role,).toBe(MessageRole.Assistant,);
    expect(row.parent_id,).toBeNull();
    expect(row.swipe_index,).toBeNull();

    // FEAT-062: latency and throughput land in their dedicated columns.
    expect(row.generation_time_ms,).toBe(1000,);
    expect(row.tokens_per_second,).toBe(1000,);

    // ... and the quality blob lands under `metadata.quality`.
    const metadata = JSON.parse(row.metadata ?? "{}",) as {
      quality?: { repetitionRate?: number; finishReason?: string; insertKind?: string };
      tool_catalog?: { tool_catalog_hash?: string; tool_catalog_version?: string };
    };

    expect(metadata,).toEqual({
      quality: {
        repetitionRate: repetitionRate(content,),
        finishReason: "stop",
        insertKind: "generated",
      },
      tool_catalog: {
        tool_catalog_hash: TOOL_CATALOG_HASH,
        tool_catalog_version: TOOL_CATALOG_VERSION,
      },
    },);
  });

  test("stamps supplied presetName and bounded layer trace (wave2 #1/#2)", async () => {
    await seedChat("chat-prov",);
    const layerTrace = layerTraceFromAssembly(
      [{ name: "lore", chars: 12, tokens: 4, dropped: true, },],
      {
        droppedTokens: 4,
        droppedSections: ["lore",],
        compacted: true,
        compactedTokens: 20,
        summary: "must not persist",
      },
    );

    const result = await storeMessage(
      makeOpts(db, {
        chatId: "chat-prov",
        actorId: "actor-chat-prov",
        presetName: "Wave2 Preset",
        layerTrace,
      },),
    );

    const row = await db
      .selectFrom("messages",)
      .select("metadata",)
      .where("id", "=", result.messageId,)
      .executeTakeFirstOrThrow();

    const parsed = JSON.parse(row.metadata ?? "{}",) as {
      quality?: {
        presetName?: string;
        insertKind?: string;
        layerTrace?: { sections: unknown[]; compression?: Record<string, unknown> };
      };
    };

    expect(parsed.quality?.presetName,).toBe("Wave2 Preset",);
    expect(parsed.quality?.insertKind,).toBe("generated",);
    expect(parsed.quality?.layerTrace?.sections,).toEqual([
      { name: "lore", chars: 12, tokens: 4, dropped: true, },
    ],);

    expect(parsed.quality?.layerTrace?.compression,).toEqual({
      droppedTokens: 4,
      droppedSections: ["lore",],
      compacted: true,
      compactedTokens: 20,
    },);

    expect(row.metadata,).not.toContain("must not persist",);
  });

  test("with parent computes swipe_index as max+1", async () => {
    await seedChat("chat-2",);
    const parentId = await insertMessages(
      db,
      "chat-2",
      "actor-chat-2",
      MessageRole.Assistant,
      "parent",
      { id: "parent-2", parent_id: null, swipe_index: null, },
    );

    const result = await storeMessage(
      makeOpts(db, {
        chatId: "chat-2",
        actorId: "actor-chat-2",
        parentMessageId: parentId,
        content: "swiped reply",
      },),
    );

    const row = await db
      .selectFrom("messages",)
      .selectAll()
      .where("id", "=", result.messageId,)
      .executeTakeFirstOrThrow();

    expect(row.parent_id,).toBe(parentId,);
    expect(row.swipe_index,).toBe(1,);
  });

  test("swipe UNIQUE race bumps candidate and retries to success", async () => {
    await seedChat("chat-3",);
    const parentId = await insertMessages(
      db,
      "chat-3",
      "actor-chat-3",
      MessageRole.Assistant,
      "parent",
      { id: "parent-3", parent_id: null, swipe_index: null, },
    );

    // One-shot trigger: abort the FIRST insert into messages with a
    // swipe-UNIQUE-style error message (the regex storeMessage matches on),
    // simulating a concurrent winner of the swipe race. The retried insert
    // passes because the flag row flips on first fire.
    sqlite.run("CREATE TABLE race_trigger_flag (fired INTEGER)",);
    sqlite.run("INSERT INTO race_trigger_flag VALUES (0)",);
    sqlite.run(
      "CREATE TRIGGER race_swipe_once BEFORE INSERT ON messages WHEN ((SELECT fired FROM race_trigger_flag) = 0) BEGIN UPDATE race_trigger_flag SET fired = 1; SELECT RAISE(FAIL, 'UNIQUE constraint failed: messages.chat_id, messages.parent_id, messages.swipe_index'); END",
    );

    try {
      const result = await storeMessage(
        makeOpts(db, {
          chatId: "chat-3",
          actorId: "actor-chat-3",
          parentMessageId: parentId,
          content: "raced reply",
        },),
      );

      const row = await db
        .selectFrom("messages",)
        .selectAll()
        .where("id", "=", result.messageId,)
        .executeTakeFirstOrThrow();

      // Both attempts used candidate max+1 = 1 (the aborted insert never
      // committed), so the successful row lands on swipe_index 1.
      expect(row.parent_id,).toBe(parentId,);
      expect(row.swipe_index,).toBe(1,);
      expect(row.content,).toBe("raced reply",);
    } finally {
      sqlite.run("DROP TRIGGER race_swipe_once",);
      sqlite.run("DROP TABLE race_trigger_flag",);
    }
  });

  test("non-UNIQUE insert error is rethrown, not retried", async () => {
    await seedChat("chat-4",);
    // parent_id points at a nonexistent message row → FK violation on
    // insert. storeMessage must surface it (no swipe-race retry masking).
    await expect(
      storeMessage(
        makeOpts(db, {
          chatId: "chat-4",
          actorId: "actor-chat-4",
          parentMessageId: "msg-does-not-exist",
          content: "orphan reply",
        },),
      ),
    ).rejects.toThrow();

    const rows = await db
      .selectFrom("messages",)
      .selectAll()
      .where("chat_id", "=", "chat-4",)
      .where("content", "=", "orphan reply",)
      .execute();

    expect(rows.length,).toBe(0,);
  });

  test("location_change narration persists a movement event on metadata", async () => {
    await seedChat("chat-mv",);

    const result = await storeMessage(
      makeOpts(db, {
        chatId: "chat-mv",
        actorId: "actor-chat-mv",
        content: "I walk to the tavern",
      },),
    );

    const row = await db
      .selectFrom("messages",)
      .selectAll()
      .where("id", "=", result.messageId,)
      .executeTakeFirstOrThrow();

    // The movement indicator merges its event into the stored metadata blob.
    const metadata = JSON.parse(row.metadata ?? "{}",) as {
      movement?: Array<{
        actorId: string;
        fromLocationId: string;
        toLocationId: string;
        pattern: string;
        timestamp: string;
      }>;
    };

    expect(metadata.movement,).toHaveLength(1,);
    expect(metadata.movement![0]!.actorId,).toBe("actor-chat-mv",);
    expect(metadata.movement![0]!.toLocationId,).toBe("the tavern",);
    expect(metadata.movement![0]!.pattern,).toBe("regex",);
  });

  test("movement-indicator failure never breaks the generation path", async () => {
    await seedChat("chat-mv-fail",);
    // Abort the metadata UPDATE that storeMovementEvents performs when it
    // merges the movement blob — simulating a storage-layer failure. The
    // message row must survive with its original (movement-free) metadata.
    sqlite.run(
      `CREATE TRIGGER npc_movement_fail BEFORE UPDATE ON messages WHEN NEW.metadata LIKE '%"movement"%' BEGIN SELECT RAISE(ABORT, 'npc-movement fail'); END`,
    );

    try {
      const result = await storeMessage(
        makeOpts(db, {
          chatId: "chat-mv-fail",
          actorId: "actor-chat-mv-fail",
          content: "I walk to the tavern",
        },),
      );

      const row = await db
        .selectFrom("messages",)
        .selectAll()
        .where("id", "=", result.messageId,)
        .executeTakeFirstOrThrow();

      const metadata = JSON.parse(row.metadata ?? "{}",) as { movement?: unknown };
      expect(metadata.movement,).toBeUndefined();
    } finally {
      sqlite.run("DROP TRIGGER npc_movement_fail",);
    }
  });

  test("profanity_filter governs stored assistant text", async () => {
    await seedChat("chat-policy",);
    const raw = "you are fuck amazing";
    await db.insertInto("system_config",).values({
      key: "profanity_filter",
      value: "false",
      description: "test",
    },).execute();

    const off = await storeMessage(
      makeOpts(db, {
        chatId: "chat-policy",
        actorId: "actor-chat-policy",
        content: raw,
      },),
    );

    const offRow = await db
      .selectFrom("messages",)
      .select("content_plaintext",)
      .where("id", "=", off.messageId,)
      .executeTakeFirstOrThrow();

    expect(offRow.content_plaintext,).toBe(raw,);

    await db
      .updateTable("system_config",)
      .set({ value: "true", },)
      .where("key", "=", "profanity_filter",)
      .execute();

    const on = await storeMessage(
      makeOpts(db, {
        chatId: "chat-policy",
        actorId: "actor-chat-policy",
        content: raw,
      },),
    );

    const onRow = await db
      .selectFrom("messages",)
      .select("content_plaintext",)
      .where("id", "=", on.messageId,)
      .executeTakeFirstOrThrow();

    expect(onRow.content_plaintext,).toMatch(/^you are \*+ amazing$/,);
  });
});
