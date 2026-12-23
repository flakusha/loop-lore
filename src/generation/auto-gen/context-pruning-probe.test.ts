// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Equivalence tests for the SQL probe fast path (R5): when the probe
 * bounds prove the exact JS total is not critical, checkAndPruneContext
 * returns false without loading history or writing anything; when the
 * bounds straddle the threshold (astral-plane content, where JS length
 * exceeds the SQLite code-point length) it falls through to the exact
 * JS path and pruning decisions are unchanged.
 */
import { describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { MessageRole, } from "../../db/enums";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { checkAndPruneContext, } from "./context-pruning";

async function fixture(slug: string,) {
  const { db, sqlite, } = await createTestDb();
  const userId = await insertUsers(db, slug, "Probe User",);
  const actorId = await insertActors(db, slug + "-actor", { user_id: userId, owner_id: userId, },);
  const chatId = await insertChats(db, slug + " chat", userId,);
  await insertChatParticipants(db, chatId, actorId,);
  return { actorId, chatId, db, sqlite, };
}

async function hiddenIds(
  db: Awaited<ReturnType<typeof fixture>>["db"],
  ids: string[],
): Promise<string[]> {
  const rows = await db
    .selectFrom("messages",)
    .select("id",)
    .where("id", "in", ids,)
    .where("visibility", "=", "auto_hidden",)
    .orderBy("created_at", "asc",)
    .execute();

  return rows.map((r,) => r.id);
}

function initLogger(): void {
  try {
    createLogger({ level: "error", },);
  } catch { /* already initialized */ }
}

describe("checkAndPruneContext SQL probe (R5 equivalence)", () => {
  test("empty chat returns false and writes nothing", async () => {
    initLogger();
    const f = await fixture("probe-empty-" + randomUUID(),);
    try {
      let updates = 0;
      const counted = f.db.withPlugin({
        transformQuery: (args,) => {
          if (args.node.kind === "UpdateQueryNode") { updates++; }
          return args.node;
        },
        transformResult: async (args,) => args.result,
      },);

      expect(await checkAndPruneContext({ database: counted, chatId: f.chatId, },),).toBe(false,);
      expect(updates,).toBe(0,);
    } finally {
      f.sqlite.close();
    }
  });

  test("below-threshold chat returns false via probe with no updates", async () => {
    initLogger();
    const f = await fixture("probe-small-" + randomUUID(),);
    try {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const id = "probe-small-" + i + "-" + randomUUID();
        ids.push(id,);
        await insertMessages(f.db, f.chatId, f.actorId, MessageRole.User, "hello", {
          created_at: "2026-01-01T00:00:0" + i + "Z",
          id,
          token_count_total: 1000,
        },);
      }

      let updates = 0;
      let total = 0;
      const counted = f.db.withPlugin({
        transformQuery: (args,) => {
          total++;
          if (args.node.kind === "UpdateQueryNode") { updates++; }
          return args.node;
        },
        transformResult: async (args,) => args.result,
      },);

      expect(await checkAndPruneContext({ database: counted, chatId: f.chatId, },),).toBe(false,);
      expect(updates,).toBe(0,);
      expect(total,).toBeLessThanOrEqual(4,);
      expect(await hiddenIds(f.db, ids,),).toEqual([],);
    } finally {
      f.sqlite.close();
    }
  });

  test("astral content straddling the bound falls through to exact JS pruning", async () => {
    initLogger();
    const f = await fixture("probe-emoji-" + randomUUID(),);
    try {
      // Each emoji is 1 code point but 2 UTF-16 units: SQLite length
      // gives 24_000 (6_000 est. tokens, not critical at 32K window),
      // JS length gives 48_000 (12_000 est. tokens; 48_000 total is
      // imminent). Only the tokensHi ceiling (2x) forces fallthrough.
      const content = "😀".repeat(24_000,);
      const ids: string[] = [];
      for (let i = 0; i < 4; i++) {
        const id = "probe-emoji-" + i + "-" + randomUUID();
        ids.push(id,);
        await insertMessages(f.db, f.chatId, f.actorId, MessageRole.User, content, {
          created_at: "2026-01-01T00:00:0" + i + "Z",
          id,
        },);
      }

      expect(await checkAndPruneContext({ database: f.db, chatId: f.chatId, },),).toBe(true,);
      const hidden = await hiddenIds(f.db, ids,);
      expect(hidden.length,).toBeGreaterThan(0,);
      expect(hidden[0],).toBe(ids[0],);
    } finally {
      f.sqlite.close();
    }
  });

  test("duplicate contents hide exactly the rows the exact path selects", async () => {
    initLogger();
    const f = await fixture("probe-dup-" + randomUUID(),);
    try {
      const content = "x".repeat(24_000,);
      const ids: string[] = [];
      for (let i = 0; i < 4; i++) {
        const id = "probe-dup-" + i + "-" + randomUUID();
        ids.push(id,);
        await insertMessages(f.db, f.chatId, f.actorId, MessageRole.User, content, {
          created_at: "2026-01-01T00:00:0" + i + "Z",
          id,
          token_count_total: 32_000,
        },);
      }

      expect(await checkAndPruneContext({ database: f.db, chatId: f.chatId, },),).toBe(true,);
      expect(await hiddenIds(f.db, ids,),).toEqual([ids[0]!,],);
    } finally {
      f.sqlite.close();
    }
  });
});
