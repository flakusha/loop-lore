// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boundary + scoping coverage for the reminders CRUD half
 * (`selectDueReminders`, `cancelReminder`, `deleteFiredReminder`,
 * `listReminders`). The dispatcher-level behaviour lives in
 * `scheduled.test.ts`; these tests pin the row-level contract it relies on.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { cancelReminder, createReminder, deleteFiredReminder, listReminders, selectDueReminders, } from "./reminders";

const NOW = new Date("2026-01-15T12:00:00.000Z",);
const PAST = new Date(NOW.getTime() - 60_000,);
const FUTURE = new Date(NOW.getTime() + 60_000,);
const EARLIER = new Date(NOW.getTime() - 120_000,);

describe("reminders CRUD boundaries", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;
  let userId: string;
  let otherUserId: string;
  let chatId: string;
  let otherChatId: string;
  let messageId: string;
  let otherMessageId: string;
  let thirdMessageId: string;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;

    userId = await insertUsers(db, "reminder-user", "Reminder User",);
    otherUserId = await insertUsers(db, "other-user", "Other User",);
    await insertActors(db, "Reminder Actor", { id: userId, actor_type: "user", },);
    await insertActors(db, "Other Actor", { id: otherUserId, actor_type: "user", },);

    chatId = await insertChats(db, "Reminder Chat", userId,);
    otherChatId = await insertChats(db, "Other Reminder Chat", otherUserId,);
    messageId = await insertMessages(db, chatId, userId, "user", "first message",);
    otherMessageId = await insertMessages(db, otherChatId, otherUserId, "user", "other message",);
    thirdMessageId = await insertMessages(db, chatId, userId, "user", "third message",);
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  /** @param remindAt @param msgId @param forUser */
  async function arm(remindAt: Date, msgId: string = messageId, forUser: string = userId,): Promise<string> {
    const result = await createReminder(db, {
      messageId: msgId,
      userId: forUser,
      remindAt: remindAt.toISOString(),
    },);

    if (!("ok" in result)) { throw new Error(`arm failed: ${result.message}`,); }
    return result.reminder.id;
  }

  test("a reminder whose remind_at is exactly now is due", async () => {
    const id = await arm(NOW,);

    const due = await selectDueReminders(db, NOW,);

    expect(due.map((r,) => r.id),).toEqual([id,],);
    expect(due[0]?.remind_at,).toBe(NOW.toISOString(),);
  });

  test("past reminders are due and future reminders are not, oldest first", async () => {
    const pastId = await arm(PAST,);
    await arm(FUTURE, thirdMessageId,);
    const earlierId = await arm(EARLIER, otherMessageId,);

    const due = await selectDueReminders(db, NOW,);

    expect(due.map((r,) => r.id),).toEqual([earlierId, pastId,],);
  });

  test("exactly-now is not due one millisecond before, and is due at the instant", async () => {
    const id = await arm(NOW,);

    expect(await selectDueReminders(db, new Date(NOW.getTime() - 1,),),).toEqual([],);
    expect((await selectDueReminders(db, NOW,)).map((r,) => r.id),).toEqual([id,],);
  });

  test("due reminders carry the chat and actor of their parent message", async () => {
    await arm(PAST, otherMessageId, otherUserId,);

    const due = await selectDueReminders(db, NOW,);

    expect(due,).toHaveLength(1,);
    expect(due[0]?.chat_id,).toBe(otherChatId,);
    expect(due[0]?.actor_id,).toBe(otherUserId,);
    expect(due[0]?.user_id,).toBe(otherUserId,);
    expect(due[0]?.message_id,).toBe(otherMessageId,);
  });

  test("a fired reminder deleted after firing does not fire on a second pass", async () => {
    const id = await arm(PAST,);

    const first = await selectDueReminders(db, NOW,);
    expect(first.map((r,) => r.id),).toEqual([id,],);
    expect(await deleteFiredReminder(db, id,),).toBe(1,);

    expect(await selectDueReminders(db, NOW,),).toEqual([],);
    expect(await deleteFiredReminder(db, id,),).toBe(0,);
    expect(await listReminders(db, userId,),).toEqual([],);
  });

  test("deleteFiredReminder on an unknown id removes nothing", async () => {
    expect(await deleteFiredReminder(db, uid(),),).toBe(0,);
  });

  test("listReminders is scoped to the user and ordered soonest first", async () => {
    const laterId = await arm(FUTURE,);
    const soonerId = await arm(PAST, otherMessageId,);
    const theirsId = await arm(NOW, messageId, otherUserId,);

    const mine = await listReminders(db, userId,);
    expect(mine.map((r,) => r.id),).toEqual([soonerId, laterId,],);
    expect(mine.every((r,) => r.userId === userId),).toBe(true,);

    const theirs = await listReminders(db, otherUserId,);
    expect(theirs.map((r,) => r.id),).toEqual([theirsId,],);
    expect(theirs.every((r,) => r.userId === otherUserId),).toBe(true,);

    expect(await listReminders(db, uid(),),).toEqual([],);
  });

  test("cancelReminder deletes only the owner's own reminder", async () => {
    const id = await arm(FUTURE,);

    const denied = await cancelReminder(db, { id, userId: otherUserId, },);
    expect(denied,).toEqual({ code: "not_found", message: "Reminder not found", },);
    expect((await listReminders(db, userId,)).map((r,) => r.id),).toEqual([id,],);

    const canceled = await cancelReminder(db, { id, userId, },);
    expect(canceled,).toEqual({ ok: true, deleted: 1, },);
    expect(await listReminders(db, userId,),).toEqual([],);

    const again = await cancelReminder(db, { id, userId, },);
    expect(again,).toEqual({ code: "not_found", message: "Reminder not found", },);
  });

  test("re-arming the same (message, user) pair replaces remind_at in place", async () => {
    const firstId = await arm(FUTURE,);
    const secondId = await arm(PAST,);

    expect(secondId,).toBe(firstId,);
    const listed = await listReminders(db, userId,);
    expect(listed,).toHaveLength(1,);
    expect(listed[0]?.remindAt,).toBe(PAST.toISOString(),);
    expect((await selectDueReminders(db, NOW,)).map((r,) => r.id),).toEqual([firstId,],);
  });

  test("due dispatch and list reads stop at their batch caps", async () => {
    const total = 501;
    const msgRows = Array.from({ length: total, }, (_, i,) => ({
      id: `bounded-msg-${i}`,
      chat_id: chatId,
      actor_id: userId,
      role: MessageRole.User,
      content: `bounded ${i}`,
    }),);

    await db.insertInto("messages",).values(msgRows,).execute();
    const reminderRows = Array.from({ length: total, }, (_, i,) => ({
      id: `bounded-rem-${i}`,
      message_id: `bounded-msg-${i}`,
      user_id: userId,
      remind_at: new Date(NOW.getTime() - (total - i) * 1000,).toISOString(),
    }),);

    await db.insertInto("message_reminders",).values(reminderRows,).execute();

    const due = await selectDueReminders(db, NOW,);
    expect(due,).toHaveLength(200,);
    expect(due[0]?.id,).toBe("bounded-rem-0",);
    expect(due.at(-1,)?.id,).toBe("bounded-rem-199",);

    const listed = await listReminders(db, userId,);
    expect(listed,).toHaveLength(500,);
    expect(listed.at(-1,)?.id,).toBe("bounded-rem-499",);
  });

  test("createReminder rejects a dangling message and an invalid instant", async () => {
    const dangling = await createReminder(db, {
      messageId: uid(),
      userId,
      remindAt: PAST.toISOString(),
    },);

    expect(dangling,).toEqual({ code: "not_found", message: "Message not found", },);

    const badDate = await createReminder(db, {
      messageId,
      userId,
      remindAt: "not-a-date",
    },);

    expect(badDate,).toEqual({ code: "bad_request", message: "remindAt must be a valid ISO-8601 instant", },);
    expect(await listReminders(db, userId,),).toEqual([],);
  });
});
