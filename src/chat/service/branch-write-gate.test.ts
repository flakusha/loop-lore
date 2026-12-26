// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Branch WRITE gates (C16): fork/switch/rename/delete/merge require
 * participant-level access (same ruling as merges); reads stay read-level.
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
import { deleteBranch, getBranch, renameBranch, } from "./branch-crud";
import { mergeBranch, } from "./branch-merge";
import { forkBranch, listBranches, switchActiveBranch, } from "./branches";

let tdb: TestDb;
let ownerId: string;
let memberId: string;
let strangerId: string;
let adminId: string;

async function seedUser(label: string,): Promise<string> {
  const id = randomUUID();
  await insertUsers(tdb.db, `${label}-${id}`, label, { id, } as never,);
  await insertActors(tdb.db, label, { id, user_id: id, owner_id: id, } as never,);
  return id;
}

interface Seeded {
  chatId: string;
  midId: string;
  leafA: string;
  leafB: string;
  branchA: string;
  branchB: string;
}

function assertOk<T extends { ok: true },>(result: T | { code: string; message: string },): asserts result is T {
  if ("code" in result) { throw new Error(`Unexpected error: ${result.code} ${result.message}`,); }
}

async function seedPublicChat(): Promise<Seeded> {
  const chatId = randomUUID();
  await insertChats(tdb.db, "Public Branches", ownerId, { id: chatId, visibility: "public", } as never,);
  await insertChatParticipants(tdb.db, chatId, ownerId, { role_in_chat: ChatParticipantRole.Owner, } as never,);
  await insertChatParticipants(tdb.db, chatId, memberId, { role_in_chat: ChatParticipantRole.Member, } as never,);
  const rootId = await insertMessages(tdb.db, chatId, ownerId, MessageRole.User, "root",);
  const midId = await insertMessages(
    tdb.db,
    chatId,
    ownerId,
    MessageRole.Assistant,
    "mid",
    { parent_id: rootId, } as never,
  );

  const leafA = await insertMessages(
    tdb.db,
    chatId,
    ownerId,
    MessageRole.User,
    "leafA",
    { parent_id: midId, } as never,
  );

  const leafB = await insertMessages(
    tdb.db,
    chatId,
    ownerId,
    MessageRole.Assistant,
    "leafB",
    { parent_id: midId, } as never,
  );

  const a = await forkBranch(tdb.db, { chatId, messageId: midId, actorId: ownerId, name: "A", },);
  assertOk(a,);
  const b = await forkBranch(tdb.db, { chatId, messageId: leafB, actorId: ownerId, name: "B", },);
  assertOk(b,);
  await switchActiveBranch(tdb.db, { chatId, branchId: a.branch.id, actorId: ownerId, },);
  return { chatId, midId, leafA, leafB, branchA: a.branch.id, branchB: b.branch.id, };
}

async function activeBranchId(chatId: string,): Promise<string | null> {
  const row = await tdb.db.selectFrom("chats",).select("active_branch_id",).where("id", "=", chatId,)
    .executeTakeFirst();

  return row?.active_branch_id ?? null;
}

async function branchCount(chatId: string,): Promise<number> {
  const rows = await tdb.db.selectFrom("chat_branches",).select("id",).where("chat_id", "=", chatId,).execute();
  return rows.length;
}

describe("branch write gates (C16)", () => {
  beforeAll(async () => {
    createLogger({ level: "error", },);
    tdb = await createTestDb();
    ownerId = await seedUser("Owner",);
    memberId = await seedUser("Member",);
    strangerId = await seedUser("Stranger",);
    adminId = await seedUser("Admin",);
  },);

  afterAll(async () => {
    await tdb.db.destroy();
  },);

  test("stranger on a public chat cannot fork (no branch created, active unchanged)", async () => {
    const s = await seedPublicChat();
    const before = await branchCount(s.chatId,);
    const result = await forkBranch(tdb.db, { chatId: s.chatId, messageId: s.leafA, actorId: strangerId, },);
    expect("code" in result && result.code,).toBe("not_found",);
    expect(await branchCount(s.chatId,),).toBe(before,);
    expect(await activeBranchId(s.chatId,),).toBe(s.branchA,);
  });

  test("stranger on a public chat cannot switch the active branch", async () => {
    const s = await seedPublicChat();
    const result = await switchActiveBranch(tdb.db, { chatId: s.chatId, branchId: s.branchB, actorId: strangerId, },);
    expect("code" in result && result.code,).toBe("not_found",);
    expect(await activeBranchId(s.chatId,),).toBe(s.branchA,);
  });

  test("stranger on a public chat cannot rename or delete a branch", async () => {
    const s = await seedPublicChat();
    const renamed = await renameBranch(tdb.db, {
      chatId: s.chatId,
      branchId: s.branchB,
      actorId: strangerId,
      name: "Hijacked",
    },);

    expect("code" in renamed && renamed.code,).toBe("not_found",);
    const row = await tdb.db.selectFrom("chat_branches",).select("name",).where("id", "=", s.branchB,)
      .executeTakeFirst();

    expect(row?.name,).toBe("B",);

    const deleted = await deleteBranch(tdb.db, { chatId: s.chatId, branchId: s.branchB, actorId: strangerId, },);
    expect("code" in deleted && deleted.code,).toBe("not_found",);
    expect(await branchCount(s.chatId,),).toBe(2,);
  });

  test("stranger on a public chat cannot merge a branch (no reparent, source kept)", async () => {
    const s = await seedPublicChat();
    const result = await mergeBranch(tdb.db, { chatId: s.chatId, branchId: s.branchB, actorId: strangerId, },);
    expect("code" in result && result.code,).toBe("not_found",);
    // B (tip leafB) is mergeable into A (tip mid): only the gate can stop it.
    const leaf = await tdb.db.selectFrom("messages",).select("parent_id",).where("id", "=", s.leafB,)
      .executeTakeFirst();

    expect(leaf?.parent_id,).toBe(s.midId,);
    expect(await branchCount(s.chatId,),).toBe(2,);
  });

  test("participant member can fork and switch on a public chat", async () => {
    const s = await seedPublicChat();
    const forked = await forkBranch(tdb.db, { chatId: s.chatId, messageId: s.leafA, actorId: memberId, },);
    assertOk(forked,);
    expect(forked.branch.isActive,).toBe(true,);

    const switched = await switchActiveBranch(tdb.db, { chatId: s.chatId, branchId: s.branchA, actorId: memberId, },);
    assertOk(switched,);
    expect(await activeBranchId(s.chatId,),).toBe(s.branchA,);
  });

  test("admin.chat role can fork as a non-member", async () => {
    const s = await seedPublicChat();
    const forked = await forkBranch(tdb.db, {
      chatId: s.chatId,
      messageId: s.leafA,
      actorId: adminId,
      userRole: "admin",
    },);

    assertOk(forked,);
  });

  test("owner can fork (creator path unchanged)", async () => {
    const s = await seedPublicChat();
    const forked = await forkBranch(tdb.db, { chatId: s.chatId, messageId: s.leafB, actorId: ownerId, },);
    assertOk(forked,);
  });

  test("reads stay read-level for a public-chat stranger (get + list)", async () => {
    const s = await seedPublicChat();
    const detail = await getBranch(tdb.db, { chatId: s.chatId, branchId: s.branchB, actorId: strangerId, },);
    assertOk(detail,);
    expect(detail.branch.id,).toBe(s.branchB,);

    const listed = await listBranches(tdb.db, s.chatId, strangerId,);
    assertOk(listed,);
    expect(listed.branches,).toHaveLength(2,);
  });
});
