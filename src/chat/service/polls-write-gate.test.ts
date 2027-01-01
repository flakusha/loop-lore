// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Poll WRITE gates (C20): createPoll and votePoll require participant-level
 * access on public chats; reads and closePoll keep their existing gates.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import { type Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { closePoll, createPoll, getMessagePoll, listChatPolls, votePoll, } from "./polls";

let dbHandle: TestDb;
let database: Kysely<DB>;
let ownerId: string;
let memberId: string;
let coOwnerId: string;
let strangerId: string;
let adminId: string;

beforeAll(async () => {
  createLogger({ level: "error", },);
  dbHandle = await createTestDb();
  database = dbHandle.db;
  ownerId = randomUUID();
  memberId = randomUUID();
  coOwnerId = randomUUID();
  strangerId = randomUUID();
  adminId = randomUUID();
  for (
    const [id, label,] of [[ownerId, "Owner",], [memberId, "Member",], [coOwnerId, "CoOwner",], [
      strangerId,
      "Stranger",
    ], [adminId, "Admin",],] as const
  ) {
    await insertUsers(database, `${label}-${id}`, label, { id, } as never,);
    await insertActors(database, label, { id, user_id: id, owner_id: id, } as never,);
  }
},);

afterAll(async () => {
  if (dbHandle?.sqlite) { dbHandle.sqlite.close(); }
},);

beforeEach(async () => {
  await database.deleteFrom("poll_votes",).execute();
  await database.deleteFrom("message_polls",).execute();
  await database.deleteFrom("messages",).execute();
  await database.deleteFrom("chat_participants",).execute();
  await database.deleteFrom("chats",).execute();
},);

async function seedWorld(): Promise<{ chatId: string; messageId: string; secondMessageId: string }> {
  const chatId = randomUUID();
  await insertChats(database, "Public Poll Chat", ownerId, {
    id: chatId,
    type: "group",
    mode: "group",
    visibility: "public",
  } as never,);

  await insertChatParticipants(database, chatId, ownerId, { role_in_chat: "owner", } as never,);
  await insertChatParticipants(database, chatId, memberId, { role_in_chat: "member", } as never,);
  await insertChatParticipants(database, chatId, coOwnerId, { role_in_chat: "owner", } as never,);
  await database.insertInto("chat_owners",).values({ id: randomUUID(), chat_id: chatId, user_id: coOwnerId, },)
    .execute();

  const messageId = await insertMessages(database, chatId, ownerId, "user", "First question?",);
  const secondMessageId = await insertMessages(database, chatId, ownerId, "user", "Second question?",);
  return { chatId, messageId, secondMessageId, };
}

async function pollRowCount(messageId: string,): Promise<number> {
  const rows = await database.selectFrom("message_polls",).select("id",).where("message_id", "=", messageId,).execute();
  return rows.length;
}

describe("poll write gates (C20)", () => {
  it("stranger on a public chat cannot create a poll (no row)", async () => {
    const { messageId, } = await seedWorld();
    const result = await createPoll({
      database,
      messageId,
      userId: strangerId,
      userRole: null,
      question: "Hijack?",
      options: ["Yes", "No",],
      multi: false,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("not_found",);
    expect(await pollRowCount(messageId,),).toBe(0,);
  });

  it("stranger on a public chat cannot vote (tally unchanged)", async () => {
    const { messageId, } = await seedWorld();
    const created = await createPoll({
      database,
      messageId,
      userId: ownerId,
      userRole: null,
      question: "Push?",
      options: ["Yes", "No",],
      multi: false,
    },);

    expect(created.ok,).toBe(true,);

    const result = await votePoll({
      database,
      messageId,
      userId: strangerId,
      userRole: null,
      optionIdx: 0,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("not_found",);
    const votes = await database.selectFrom("poll_votes",).select("id",).where("user_id", "=", strangerId,).execute();
    expect(votes,).toHaveLength(0,);
  });

  it("participant member can create and vote", async () => {
    const { messageId, } = await seedWorld();
    const created = await createPoll({
      database,
      messageId,
      userId: memberId,
      userRole: null,
      question: "Member poll?",
      options: ["Yes", "No",],
      multi: false,
    },);

    expect(created.ok,).toBe(true,);

    const voted = await votePoll({
      database,
      messageId,
      userId: memberId,
      userRole: null,
      optionIdx: 1,
    },);

    expect(voted.ok,).toBe(true,);
    if (!voted.ok) { return; }
    expect(voted.poll.tallies.find((t,) => t.optionIdx === 1)?.count,).toBe(1,);
  });

  it("chat owner (non-creator) and admin.chat role can create as non-participants/owners respectively", async () => {
    const { messageId, secondMessageId, } = await seedWorld();
    const byCoOwner = await createPoll({
      database,
      messageId,
      userId: coOwnerId,
      userRole: null,
      question: "Co-owner poll?",
      options: ["Yes", "No",],
      multi: false,
    },);

    expect(byCoOwner.ok,).toBe(true,);

    const byAdmin = await createPoll({
      database,
      messageId: secondMessageId,
      userId: adminId,
      userRole: "admin",
      question: "Admin poll?",
      options: ["Yes", "No",],
      multi: false,
    },);

    expect(byAdmin.ok,).toBe(true,);
    expect(await pollRowCount(secondMessageId,),).toBe(1,);
  });

  it("stranger reads still succeed on a public chat (get + list)", async () => {
    const { chatId, messageId, } = await seedWorld();
    await createPoll({
      database,
      messageId,
      userId: ownerId,
      userRole: null,
      question: "Push?",
      options: ["Yes", "No",],
      multi: false,
    },);

    const got = await getMessagePoll({ database, messageId, userId: strangerId, userRole: null, },);
    expect(got.ok,).toBe(true,);

    const listed = await listChatPolls({ database, chatId, userId: strangerId, userRole: null, },);
    expect(listed.ok,).toBe(true,);
    if (!listed.ok) { return; }
    expect(listed.polls,).toHaveLength(1,);
  });

  it("closePoll behavior unchanged: member forbidden, creator succeeds", async () => {
    const { messageId, } = await seedWorld();
    await createPoll({
      database,
      messageId,
      userId: ownerId,
      userRole: null,
      question: "Push?",
      options: ["Yes", "No",],
      multi: false,
    },);

    const byMember = await closePoll({ database, messageId, userId: memberId, userRole: null, },);
    expect(byMember.ok,).toBe(false,);
    if (byMember.ok) { return; }
    expect(byMember.error.code,).toBe("forbidden",);

    const byCreator = await closePoll({ database, messageId, userId: ownerId, userRole: null, },);
    expect(byCreator.ok,).toBe(true,);
    if (!byCreator.ok) { return; }
    expect(byCreator.poll.closed,).toBe(true,);
  });
});
