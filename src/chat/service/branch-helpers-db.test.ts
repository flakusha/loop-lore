// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import {
  BRANCH_NOT_FOUND,
  loadBranch,
  messagePathChain,
  withBranch,
  withMeta,
  withMetaBatch,
} from "./branch-helpers-db";

let db: Kysely<DB>;
let userId: string;
let actorId: string;
let chatId: string;
let m1: string;
let m2: string;
let m3: string;
let branchId: string;
let branch2Id: string;

beforeEach(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());
  userId = uid();
  await insertUsers(db, "Owner", "Owner", { id: userId, } as never,);
  actorId = uid();
  await insertActors(db, "Actor", { id: actorId, user_id: userId, owner_id: userId, } as never,);
  chatId = uid();
  await insertChats(db, "Branch chat", userId, { id: chatId, } as never,);

  m1 = await insertMessages(db, chatId, actorId, "user", "root", {
    id: uid(),
    created_at: "2024-01-01T00:00:00Z",
  },);

  m2 = await insertMessages(db, chatId, actorId, "assistant", "mid", {
    id: uid(),
    parent_id: m1,
    created_at: "2024-01-02T00:00:00Z",
  },);

  m3 = await insertMessages(db, chatId, actorId, "user", "tip", {
    id: uid(),
    parent_id: m2,
    created_at: "2024-01-03T00:00:00Z",
  },);

  branchId = uid();
  branch2Id = uid();
  await db.insertInto("chat_branches",).values([
    { id: branchId, chat_id: chatId, parent_message_id: m3, name: "Main", is_active: 1, },
    { id: branch2Id, chat_id: chatId, parent_message_id: m2, name: "Fork", is_active: 0, },
  ],).execute();
},);

afterEach(async () => {
  await db.destroy();
},);

describe("BRANCH_NOT_FOUND", () => {
  test("is the shared 404 shape", () => {
    expect(BRANCH_NOT_FOUND,).toEqual({ code: "not_found", message: "Branch not found in chat", },);
  });
});

describe("loadBranch", () => {
  test("loads a branch owned by the chat", async () => {
    const row = await loadBranch(db, chatId, branchId,);
    expect(row?.id,).toBe(branchId,);
    expect(row?.parent_message_id,).toBe(m3,);
  });

  test("returns null for a missing branch or another chat", async () => {
    expect(await loadBranch(db, chatId, uid(),),).toBeNull();
    expect(await loadBranch(db, uid(), branchId,),).toBeNull();
  });
});

describe("messagePathChain", () => {
  test("walks root-to-tip and truncates at maxDepth keeping the tip side", async () => {
    const chain = await sql<{ id: string }>`
      ${messagePathChain(chatId, m3, 100,)}
      SELECT id FROM chain ORDER BY depth DESC
    `.execute(db,);

    expect(chain.rows.map((r,) => r.id),).toEqual([m1, m2, m3,],);

    const truncated = await sql<{ id: string }>`
      ${messagePathChain(chatId, m3, 2,)}
      SELECT id FROM chain ORDER BY depth DESC
    `.execute(db,);

    expect(truncated.rows.map((r,) => r.id),).toEqual([m2, m3,],);
  });
});

describe("withBranch", () => {
  test("runs the callback with the loaded row for the owner", async () => {
    const seen: string[] = [];
    const result = await withBranch(db, { chatId, branchId, actorId: userId, }, async (row,) => {
      seen.push(row.id,);
      return { ok: true, };
    },);

    expect(result,).toEqual({ ok: true, },);
    expect(seen,).toEqual([branchId,],);
  });

  test("missing branch yields BRANCH_NOT_FOUND without running", async () => {
    let ran = false;
    const result = await withBranch(db, { chatId, branchId: uid(), actorId: userId, }, async () => {
      ran = true;
      return {};
    },);

    expect(ran,).toBe(false,);
    expect(result,).toBe(BRANCH_NOT_FOUND,);
  });

  test("access is checked before the branch lookup", async () => {
    let ran = false;
    const result = await withBranch(db, { chatId: uid(), branchId, actorId: userId, }, async () => {
      ran = true;
      return {};
    },);

    expect(ran,).toBe(false,);
    expect(result,).toMatchObject({ code: "not_found", message: "Chat not found", },);
  });
});

describe("withMeta / withMetaBatch", () => {
  test("decorates rows with walk-derived counts in caller order", async () => {
    const rows = [
      await loadBranch(db, chatId, branchId,),
      await loadBranch(db, chatId, branch2Id,),
    ];

    const meta = await withMetaBatch(db, chatId, rows.map((r,) => r!),);

    expect(meta.map((m,) => [m.id, m.messageCount, m.isActive,]),).toEqual([
      [branchId, 3, true,],
      [branch2Id, 2, false,],
    ],);

    expect(meta[0]?.lastActivity,).toBe("2024-01-03T00:00:00Z",);
  });

  test("withMeta decorates a single row; empty batch stays empty", async () => {
    const row = await loadBranch(db, chatId, branchId,);
    const single = await withMeta(db, chatId, row!,);
    expect(single.messageCount,).toBe(3,);
    expect(await withMetaBatch(db, chatId, [],),).toEqual([],);
  });
});
