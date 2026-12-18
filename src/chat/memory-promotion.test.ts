// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the assistant-scope promotion boundary: rows stored via
 * `storeMemoriesWithScope` with scope `assistant` keep the assistant/shared
 * marking that `assertAssistantScopeMarking` (memory/provision) enforces.
 *
 * Resource contract: one in-memory migrated DB per test, unique actor/chat
 * ids, destroyed in afterAll.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { assertAssistantScopeMarking, } from "../memory/provision";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../test-utils/insert-helpers";
import { detectScope, storeMemoriesWithScope, } from "./memory-promotion";

let db: Kysely<DB>;
let actorId = "";
let chatId = "";
let ownerId = "";

beforeAll(async () => {
  const fixture = await createTestDb();
  db = fixture.db;
  ownerId = `user-promo-${crypto.randomUUID()}`;
  await insertUsers(db, `promo-${ownerId}`, "Promoter", { id: ownerId, } as never,);
  actorId = `actor-promo-${crypto.randomUUID()}`;
  chatId = `chat-promo-${crypto.randomUUID()}`;
  await insertActors(db, "Promoter", {
    id: actorId,
    actor_type: "character",
    owner_id: ownerId,
  } as never,);

  await insertChats(db, "Promotion Chat", ownerId, { id: chatId, } as never,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("assistant-scope promotion marking", () => {
  test("detectScope maps assistant-role messages to the assistant scope", () => {
    expect(detectScope("anything", "assistant", "world-1", ["p1",],),).toBe("assistant",);
    expect(detectScope("anything", "system", null, [],),).toBe("assistant",);
    expect(detectScope("anything", "user", null, [],),).toBe("character",);
    expect(detectScope("anything", "user", "world-1", [],),).toBe("world",);
  });

  test("storeMemoriesWithScope stores assistant rows as assistant/shared", async () => {
    const ids = await storeMemoriesWithScope(db, actorId, chatId, [
      { content: "assistant fact", memoryType: "episodic", confidence: 0.9, importance: 0.5, keywords: [], },
    ], "assistant",);

    expect(ids,).toHaveLength(1,);
    const row = await db
      .selectFrom("actor_memories",)
      .select(["scope", "privacy",],)
      .where("id", "=", ids[0]!,)
      .executeTakeFirst();

    expect(row,).toBeDefined();
    assertAssistantScopeMarking({ scope: row!.scope, privacy: row!.privacy, },);
  });

  test("promoted rows inherit the source chat timeline and provenance", async () => {
    const altChatId = `chat-promo-${crypto.randomUUID()}`;
    await insertChats(db, "Alt timeline chat", ownerId, { id: altChatId, timeline_id: "alt", } as never,);

    const ids = await storeMemoriesWithScope(
      db,
      actorId,
      altChatId,
      [
        {
          content: `timeline fact ${crypto.randomUUID()}`,
          memoryType: "episodic",
          confidence: 0.9,
          importance: 0.5,
          keywords: [],
        },
      ],
      "character",
      {
        sourceMessageIds: ["msg-source-1",],
        extractionKind: "compaction",
      },
    );

    expect(ids,).toHaveLength(1,);
    const row = await db
      .selectFrom("actor_memories",)
      .select([
        "timeline_id",
        "source_message_id",
        "source_message_ids",
        "source_chat_ids",
        "extraction_kind",
        "review_status",
      ],)
      .where("id", "=", ids[0]!,)
      .executeTakeFirstOrThrow();

    expect(row.timeline_id,).toBe("alt",);
    expect(row.source_message_id,).toBe("msg-source-1",);
    expect(JSON.parse(row.source_message_ids ?? "[]",),).toEqual(["msg-source-1",],);
    expect(JSON.parse(row.source_chat_ids ?? "[]",),).toEqual([altChatId,],);
    expect(row.extraction_kind,).toBe("compaction",);
    expect(row.review_status,).toBe("committed",);
  });

  test("assertion rejects a drifted marking (the leak guard)", () => {
    expect(() => assertAssistantScopeMarking({ scope: "character", privacy: "shared", },)).toThrow(/drift/,);
  });

  test("the read-back guard throws when the stored row drifts", async () => {
    // Simulate post-insert drift (a trigger or concurrent writer): a wrapper
    // that rewrites assistant rows on the way out of any read — including the
    // promotion path's own read-back select.
    const drifted = driftingDb(db,);

    await expect(
      storeMemoriesWithScope(drifted, actorId, chatId, [
        {
          content: `drifted fact ${crypto.randomUUID()}`,
          memoryType: "episodic",
          confidence: 0.9,
          importance: 0.5,
          keywords: [],
        },
      ], "assistant",),
    ).rejects.toThrow(/drift/,);
  });
});

/**
 * A Kysely wrapper whose reads return assistant rows drifted to `harness`.
 * Proves the promotion guard asserts what the DATABASE returns, not the
 * literal the caller built.
 * @param base - the real handle
 * @returns a handle with the same surface, drifting reads
 */
function driftingDb(base: Kysely<DB>,): Kysely<DB> {
  const driftRow = (row: unknown,): unknown => {
    const record = row as { scope?: string } | null;
    return record?.scope === "assistant" ? { ...record, scope: "harness", } : row;
  };

  // Kysely types use private fields, so every function is bound to the REAL
  // target/builder before being handed out of the proxy. Chained builders are
  // re-wrapped so the terminal read stays intercepted.
  const wrapBuilder = (builder: object,): object =>
    new Proxy(builder, {
      get(b, key,) {
        const value = Reflect.get(b, key, b,);
        if (typeof value !== "function") { return value; }
        if (key === "executeTakeFirstOrThrow" || key === "executeTakeFirst") {
          const original = (value as (
            ...callArgs: unknown[]
          ) => Promise<unknown>).bind(b,);

          return async (...callArgs: unknown[]) => driftRow(await original(...callArgs,),);
        }

        const bound = (value as (...callArgs: unknown[]) => unknown).bind(b,);
        return (...callArgs: unknown[]) => {
          const next = bound(...callArgs,);
          return typeof next === "object" && next !== null && !(next instanceof Promise)
            ? wrapBuilder(next,)
            : next;
        };
      },
    },);

  return new Proxy(base, {
    get(target, prop,) {
      if (prop === "selectFrom") {
        return (table: Parameters<Kysely<DB>["selectFrom"]>[0],) => wrapBuilder(target.selectFrom(table,),);
      }

      const value = Reflect.get(target, prop, target,);
      return typeof value === "function" ? (value as (...callArgs: unknown[]) => unknown).bind(target,) : value;
    },
  },) as Kysely<DB>;
}
