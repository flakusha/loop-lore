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
import type {
  Kysely,
  Plugin,
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
  QueryResult,
  RootOperationNode,
  UnknownRow,
} from "kysely";
import type { DB, } from "../db/schema";
import { assertAssistantScopeMarking, } from "../memory/provision";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../test-utils/insert-helpers";
import { detectScope, storeMemoriesWithScope, } from "./memory-promotion";

let db: Kysely<DB>;
let actorId = "";
let chatId = "";

beforeAll(async () => {
  const fixture = await createTestDb();
  db = fixture.db;
  const ownerId = `user-promo-${crypto.randomUUID()}`;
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

  test("assertion rejects a drifted marking (the leak guard)", () => {
    expect(() => assertAssistantScopeMarking({ scope: "character", privacy: "shared", },)).toThrow(/drift/,);
  });

  test("the read-back guard throws when the stored row drifts", async () => {
    // Simulate post-insert drift (a trigger or concurrent writer) with a
    // Kysely result plugin that rewrites assistant rows on the way out —
    // including the promotion read-back select.
    class DriftPlugin implements Plugin<DB> {
      transformQuery(args: PluginTransformQueryArgs,): RootOperationNode {
        return args.node;
      }
      async transformResult(args: PluginTransformResultArgs,): Promise<QueryResult<UnknownRow>> {
        args.result.rows = args.result.rows.map((row,) => {
          const record = row as { scope?: string };
          return record.scope === "assistant" ? { ...record, scope: "harness", } : row;
        },);

        return args.result;
      }
    }

    await expect(
      storeMemoriesWithScope(db.withPlugin(new DriftPlugin(),), actorId, chatId, [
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
