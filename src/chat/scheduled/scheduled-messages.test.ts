// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boundary + scoping coverage for the scheduled-messages CRUD half
 * (`selectDueScheduledMessages`, `markScheduledSent`,
 * `cancelScheduledMessage`, `listScheduledMessages`). Dispatcher behaviour
 * lives in `scheduled.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import {
  cancelScheduledMessage,
  listScheduledMessages,
  markScheduledSent,
  scheduleMessage,
  selectDueScheduledMessages,
} from "./scheduled-messages";

const NOW = new Date("2026-01-15T12:00:00.000Z",);
const PAST = new Date(NOW.getTime() - 60_000,);
const FUTURE = new Date(NOW.getTime() + 60_000,);
const EARLIER = new Date(NOW.getTime() - 120_000,);

describe("scheduled-messages CRUD boundaries", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;
  let userId: string;
  let otherUserId: string;
  let chatId: string;
  let otherChatId: string;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;

    userId = await insertUsers(db, "scheduled-user", "Scheduled User",);
    otherUserId = await insertUsers(db, "scheduled-other", "Scheduled Other",);
    chatId = await insertChats(db, "Scheduled Chat", userId,);
    otherChatId = await insertChats(db, "Other Scheduled Chat", otherUserId,);
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  /** @param sendAt @param inChat @param by */
  async function park(sendAt: Date, inChat: string = chatId, by: string = userId,): Promise<string> {
    const result = await scheduleMessage(db, {
      chatId: inChat,
      authorId: by,
      body: `parked at ${sendAt.toISOString()}`,
      sendAt: sendAt.toISOString(),
    },);

    if (!("ok" in result)) { throw new Error(`park failed: ${result.message}`,); }
    return result.scheduled.id;
  }

  /** @param id */
  async function statusOf(id: string,): Promise<string | undefined> {
    const rows = await listScheduledMessages(db, chatId,);
    return rows.find((r,) => r.id === id)?.status;
  }

  test("a message whose send_at is exactly now is due", async () => {
    const id = await park(NOW,);

    const due = await selectDueScheduledMessages(db, NOW,);

    expect(due.map((r,) => r.id),).toEqual([id,],);
    expect(due[0]?.send_at,).toBe(NOW.toISOString(),);
    expect(due[0]?.status,).toBe("pending",);
  });

  test("past messages are due and future messages are not, oldest first", async () => {
    const pastId = await park(PAST,);
    await park(FUTURE,);
    const earlierId = await park(EARLIER, otherChatId, otherUserId,);

    const due = await selectDueScheduledMessages(db, NOW,);

    expect(due.map((r,) => r.id),).toEqual([earlierId, pastId,],);
    expect(due[0]?.chat_id,).toBe(otherChatId,);
  });

  test("exactly-now is not due one millisecond before, and is due at the instant", async () => {
    const id = await park(NOW,);

    expect(await selectDueScheduledMessages(db, new Date(NOW.getTime() - 1,),),).toEqual([],);
    expect((await selectDueScheduledMessages(db, NOW,)).map((r,) => r.id),).toEqual([id,],);
  });

  test("canceled and sent messages are never due, even when past send_at", async () => {
    const canceledId = await park(PAST,);
    const sentId = await park(PAST,);
    await cancelScheduledMessage(db, { chatId, id: canceledId, requesterId: userId, },);
    await markScheduledSent(db, sentId,);

    expect(await selectDueScheduledMessages(db, NOW,),).toEqual([],);
    expect(await statusOf(canceledId,),).toBe("canceled",);
    expect(await statusOf(sentId,),).toBe("sent",);
  });

  test("markScheduledSent flips pending to sent and is a no-op afterwards", async () => {
    const id = await park(FUTURE,);
    const canceledId = await park(FUTURE,);
    await cancelScheduledMessage(db, { chatId, id: canceledId, requesterId: userId, },);

    await markScheduledSent(db, id,);
    expect(await statusOf(id,),).toBe("sent",);

    // Second mark, and a mark on a canceled row, must not change anything.
    await markScheduledSent(db, id,);
    await markScheduledSent(db, canceledId,);
    await markScheduledSent(db, uid(),);
    expect(await statusOf(id,),).toBe("sent",);
    expect(await statusOf(canceledId,),).toBe("canceled",);
  });

  test("listScheduledMessages is scoped to the chat and ordered oldest send_at first", async () => {
    const laterId = await park(FUTURE,);
    const soonerId = await park(PAST,);
    await markScheduledSent(db, soonerId,);
    const otherChatIdRow = await park(EARLIER, otherChatId, otherUserId,);

    const listed = await listScheduledMessages(db, chatId,);
    expect(listed.map((r,) => r.id),).toEqual([soonerId, laterId,],);
    // History is included: the sent row stays listed alongside pending ones.
    expect(listed.map((r,) => r.status),).toEqual(["sent", "pending",],);
    expect(listed.every((r,) => r.chatId === chatId),).toBe(true,);

    expect((await listScheduledMessages(db, otherChatId,)).map((r,) => r.id),).toEqual([otherChatIdRow,],);
    expect(await listScheduledMessages(db, uid(),),).toEqual([],);
  });

  test("cancelScheduledMessage cancels a pending message for its author only", async () => {
    const id = await park(FUTURE,);

    const denied = await cancelScheduledMessage(db, { chatId, id, requesterId: otherUserId, },);
    expect(denied,).toEqual({ code: "forbidden", message: "Not the author of this scheduled message", },);
    expect(await statusOf(id,),).toBe("pending",);

    const canceled = await cancelScheduledMessage(db, { chatId, id, requesterId: userId, },);
    expect(canceled,).toEqual({ ok: true, canceled: true, },);
    expect(await statusOf(id,),).toBe("canceled",);

    // A canceled row is no longer pending, so a second cancel reports false.
    const again = await cancelScheduledMessage(db, { chatId, id, requesterId: userId, },);
    expect(again,).toEqual({ ok: true, canceled: false, },);
  });

  test("cancelScheduledMessage cannot reach a row in another chat, even for its author", async () => {
    const id = await park(FUTURE, otherChatId, userId,);

    const wrongChat = await cancelScheduledMessage(db, { chatId, id, requesterId: userId, },);
    expect(wrongChat,).toEqual({ code: "not_found", message: "Scheduled message not found", },);

    const rightChat = await listScheduledMessages(db, otherChatId,);
    expect(rightChat.find((r,) => r.id === id)?.status,).toBe("pending",);

    const missing = await cancelScheduledMessage(db, { chatId, id: uid(), requesterId: userId, },);
    expect(missing,).toEqual({ code: "not_found", message: "Scheduled message not found", },);
  });

  test("cancelScheduledMessage on a sent row reports canceled:false and keeps it sent", async () => {
    const id = await park(PAST,);
    await markScheduledSent(db, id,);

    const result = await cancelScheduledMessage(db, { chatId, id, requesterId: userId, },);

    expect(result,).toEqual({ ok: true, canceled: false, },);
    expect(await statusOf(id,),).toBe("sent",);
  });

  test("due dispatch and list reads stop at their batch caps", async () => {
    const total = 501;
    const rows = Array.from({ length: total, }, (_, i,) => ({
      id: `bounded-${i}`,
      chat_id: chatId,
      author_id: userId,
      body: `bounded ${i}`,
      send_at: new Date(NOW.getTime() - (total - i) * 1000,).toISOString(),
      status: "pending",
    }),);

    await db.insertInto("scheduled_messages",).values(rows,).execute();

    const due = await selectDueScheduledMessages(db, NOW,);
    expect(due,).toHaveLength(200,);
    expect(due[0]?.id,).toBe("bounded-0",);
    expect(due.at(-1,)?.id,).toBe("bounded-199",);

    const listed = await listScheduledMessages(db, chatId,);
    expect(listed,).toHaveLength(500,);
    expect(listed.at(-1,)?.id,).toBe("bounded-499",);
  });

  test("scheduleMessage rejects an empty body and an invalid instant", async () => {
    const empty = await scheduleMessage(db, {
      chatId,
      authorId: userId,
      body: "   ",
      sendAt: PAST.toISOString(),
    },);

    expect(empty,).toEqual({ code: "bad_request", message: "Message body cannot be empty", },);

    const badDate = await scheduleMessage(db, {
      chatId,
      authorId: userId,
      body: "hello",
      sendAt: "not-a-date",
    },);

    expect(badDate,).toEqual({ code: "bad_request", message: "sendAt must be a valid ISO-8601 instant", },);
    expect(await listScheduledMessages(db, chatId,),).toEqual([],);
  });
});
