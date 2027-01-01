// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Equivalence tests for batch branch listing (R5): the single-CTE
 * withMetaBatch must return exactly what the old per-branch
 * withMeta (tip lookup + walkMessagePath) returned, in caller order,
 * without one statement pair per branch.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { ChatParticipantRole, MessageRole, } from "../../db/enums";
import { createLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { listBranches, walkMessagePath, } from "./branch-helpers";
import { listBranchesPage, } from "./branch-list";
import { forkBranch, } from "./branches";
import type { ServiceError, } from "./types";

/** Assert a Result succeeded, failing the test with the service own code. */
function ok<T extends { ok: true },>(result: T | ServiceError,): T {
  if ("code" in result) { throw new Error(`Unexpected error: ${result.code} ${result.message}`,); }
  return result;
}

describe("branch listing batch meta (R5 equivalence)", () => {
  let tdb: TestDb;
  let ownerId: string;

  async function newChat(prefix: string,): Promise<string> {
    const chatId = randomUUID();
    await insertChats(tdb.db, prefix, ownerId, { id: chatId, type: "direct", mode: "direct", } as never,);
    await insertChatParticipants(
      tdb.db,
      chatId,
      ownerId,
      { role_in_chat: ChatParticipantRole.Owner, } as never,
    );

    return chatId;
  }

  async function msg(chatId: string, content: string, parentId?: string,): Promise<string> {
    return insertMessages(
      tdb.db,
      chatId,
      ownerId,
      MessageRole.User,
      content,
      parentId ? { parent_id: parentId, } as never : undefined,
    );
  }

  async function fork(chatId: string, messageId: string,): Promise<string> {
    return ok(await forkBranch(tdb.db, { chatId, messageId, actorId: ownerId, },),).branch.id;
  }

  beforeAll(async () => {
    createLogger({ level: "error", },);
    tdb = await createTestDb();
    ownerId = randomUUID();
    await insertUsers(tdb.db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertActors(
      tdb.db,
      "Owner",
      { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,
    );
  },);

  afterAll(async () => {
    await tdb.db.destroy();
  },);

  test("empty chat lists no branches (page and full)", async () => {
    const chatId = await newChat("BatchEmpty",);

    const page = ok(await listBranchesPage(tdb.db, { chatId, actorId: ownerId, },),);
    expect(page.branches,).toEqual([],);
    expect(page.nextCursor,).toBeNull();

    const all = ok(await listBranches(tdb.db, chatId, ownerId,),);
    expect(all.branches,).toEqual([],);
  });

  test("deep tree + shared ancestors match per-branch walk semantics", async () => {
    const chatId = await newChat("BatchDeep",);
    const chain: string[] = [];
    let parent: string | undefined;
    for (let i = 0; i < 12; i++) {
      parent = await msg(chatId, `m${i}`, parent,);
      chain.push(parent,);
    }

    const sideLeaf = await msg(chatId, "side", chain[5],);
    const rootBranch = await fork(chatId, chain[0]!,);
    const midBranch = await fork(chatId, chain[5]!,);
    const tipBranch = await fork(chatId, chain[11]!,);
    const sideBranch = await fork(chatId, sideLeaf,);

    const all = ok(await listBranches(tdb.db, chatId, ownerId,),);
    expect(all.branches.map((b,) => b.id).sort(),).toEqual([rootBranch, midBranch, tipBranch, sideBranch,].sort(),);

    for (const branch of all.branches) {
      const expectedCount = (await walkMessagePath(tdb.db, chatId, branch.parentMessageId,)).length;
      const tip = await tdb.db
        .selectFrom("messages",)
        .select("created_at",)
        .where("id", "=", branch.parentMessageId,)
        .executeTakeFirst();

      expect(branch.messageCount,).toBe(expectedCount,);
      expect(branch.lastActivity,).toBe(tip?.created_at ?? null,);
    }

    expect(all.branches.map((b,) => b.messageCount).sort((a, b,) => a - b),).toEqual([1, 6, 7, 12,],);
  });

  test("single branch page matches the full listing", async () => {
    const chatId = await newChat("BatchSingle",);
    const rootId = await msg(chatId, "root",);
    const branchId = await fork(chatId, rootId,);

    const page = ok(await listBranchesPage(tdb.db, { chatId, actorId: ownerId, limit: 20, },),);
    const all = ok(await listBranches(tdb.db, chatId, ownerId,),);

    expect(page.branches,).toEqual(all.branches,);
    expect(page.branches[0]?.id,).toBe(branchId,);
    expect(page.branches[0]?.messageCount,).toBe(1,);
    expect(page.nextCursor,).toBeNull();
  });

  test("paginated pages concatenate to the full listing in order", async () => {
    const chatId = await newChat("BatchPage",);
    const rootId = await msg(chatId, "root",);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(await fork(chatId, await msg(chatId, `alt${i}`, rootId,),),);
    }

    const all = ok(await listBranches(tdb.db, chatId, ownerId,),);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const page = ok(await listBranchesPage(tdb.db, { chatId, actorId: ownerId, limit: 2, cursor, },),);
      seen.push(...page.branches.map((b,) => b.id),);
      if (!page.nextCursor) { break; }
      cursor = page.nextCursor;
    }

    const reference = ok(await listBranchesPage(tdb.db, { chatId, actorId: ownerId, limit: 100, },),);
    expect(seen,).toEqual(reference.branches.map((b,) => b.id),);
    expect(seen.slice().sort(),).toEqual(ids.slice().sort(),);
    expect(all.branches.map((b,) => b.id).sort(),).toEqual(ids.slice().sort(),);
  });

  test("listing issues a constant number of statements regardless of branch count", async () => {
    const chatId = await newChat("BatchCount",);
    const rootId = await msg(chatId, "root",);
    let tip = rootId;
    for (let i = 0; i < 6; i++) {
      tip = await msg(chatId, `chain${i}`, tip,);
      await fork(chatId, tip,);
    }

    let queryCount = 0;
    const counted = tdb.db.withPlugin({
      transformQuery: (args,) => {
        queryCount++;
        return args.node;
      },
      transformResult: async (args,) => args.result,
    },);

    const page = ok(await listBranchesPage(counted, { chatId, actorId: ownerId, limit: 20, },),);

    expect(page.branches,).toHaveLength(6,);
    expect(queryCount,).toBeLessThanOrEqual(6,);
  });
});
