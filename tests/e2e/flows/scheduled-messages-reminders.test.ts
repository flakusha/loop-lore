// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: Scheduled messages + reminders
 *
 * Covers the full HTTP + SQLite lifecycle of parked messages and message
 * reminders: author create/list, outsider denial, cancel authorization, and
 * one explicit `dispatchDue` pass that delivers a due message exactly once
 * and fires a due reminder exactly once.
 *
 * Sessions are minted directly (see helpers/session.ts): the login endpoint
 * is rate limited per IP process-wide, so a full-suite run would otherwise
 * exhaust the shared budget.
 */

import { dispatchDue, } from "@/chat/scheduled";
import {
  ChatVisibility,
  MessageRole,
  NotificationType,
  UserRole,
  UserStatus,
} from "@/db/enums";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "@/test-utils/insert-helpers";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";
import { createTestSession, type TestSession, } from "../helpers/session";

/** Password hash for user rows created outside the seed helper. */
const PASSWORD_HASH = "$2b$04$anSd/tkwm/jhqfjGUZOdkurfsavDtfDeUM7dwdc/MQY.4upTC8ikG";

/** Chat participant who is not the author of any scheduled row. */
const PARTICIPANT = {
  id: "b0000101-0000-4000-a000-000000000001",
  username: "e2escheduledparticipant",
};

/** Authenticated user with no access to the chat. */
const OUTSIDER = {
  id: "b0000102-0000-4000-a000-000000000002",
  username: "e2escheduledoutsider",
};

interface ScheduledMessage {
  id: string;
  chatId: string;
  authorId: string;
  body: string;
  sendAt: string;
  status: string;
}

interface Reminder {
  id: string;
  messageId: string;
  userId: string;
  remindAt: string;
}

describe("Scheduled Messages + Reminders E2E", () => {
  let server: TestServer;
  let authorApi: ApiClient;
  let participantApi: ApiClient;
  let outsiderApi: ApiClient;
  let authorSession: TestSession;
  let participantSession: TestSession;
  let outsiderSession: TestSession;

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, },);
    await seedUsers(server.db,);

    const db = server.db;
    await insertUsers(db, PARTICIPANT.username, "Scheduled Participant", {
      id: PARTICIPANT.id,
      secret_hash: PASSWORD_HASH,
      role: UserRole.User,
      status: UserStatus.Active,
      settings: "{}",
    },);

    await insertUsers(db, OUTSIDER.username, "Scheduled Outsider", {
      id: OUTSIDER.id,
      secret_hash: PASSWORD_HASH,
      role: UserRole.User,
      status: UserStatus.Active,
      settings: "{}",
    },);

    await insertActors(db, "Scheduled Participant", { id: PARTICIPANT.id, user_id: PARTICIPANT.id, },);
    await insertActors(db, "Scheduled Outsider", { id: OUTSIDER.id, user_id: OUTSIDER.id, },);

    authorSession = await createTestSession(db, SEED.user.id, UserRole.User,);
    participantSession = await createTestSession(db, PARTICIPANT.id, UserRole.User,);
    outsiderSession = await createTestSession(db, OUTSIDER.id, UserRole.User,);

    authorApi = createClient(server.url,);
    authorApi.setToken(authorSession.token,);
    participantApi = createClient(server.url,);
    participantApi.setToken(participantSession.token,);
    outsiderApi = createClient(server.url,);
    outsiderApi.setToken(outsiderSession.token,);
  },);

  afterAll(async () => {
    if (server) { await server.close(); }
  },);

  /**
   * Create a private chat owned by the author with the participant added.
   * @param name Chat name.
   * @returns the new chat id.
   */
  async function makeChat(name: string,): Promise<string> {
    const chatId = await insertChats(server.db, name, SEED.user.id, {
      visibility: ChatVisibility.Private,
    },);

    await insertChatParticipants(server.db, chatId, PARTICIPANT.id,);
    return chatId;
  }

  /**
   * Find one `scheduled:<id>` delivery in a chat.
   * @param chatId Chat to search.
   * @param scheduledId Scheduled row id.
   * @returns matching message rows.
   */
  async function findDelivered(chatId: string, scheduledId: string,) {
    return server.db
      .selectFrom("messages",)
      .select(["id", "chat_id",],)
      .where("chat_id", "=", chatId,)
      .where("idempotency_key", "=", `scheduled:${scheduledId}`,)
      .execute();
  }

  test("author schedules a due message, outsider is denied, dispatch sends once", async () => {
    const chatId = await makeChat("Scheduled Send E2E",);
    const sendAt = new Date(Date.now() - 60_000,).toISOString();

    const outsiderList = await outsiderApi.get(`/api/v1/chats/${chatId}/scheduled`,);
    expect(outsiderList.status,).toBe(404,);

    const outsiderCreate = await outsiderApi.post(`/api/v1/chats/${chatId}/scheduled`, {
      body: "outsider attempt",
      sendAt,
    },);

    expect(outsiderCreate.status,).toBe(404,);

    const created = await authorApi.post<ScheduledMessage>(`/api/v1/chats/${chatId}/scheduled`, {
      body: "Delivered by the scheduler",
      sendAt,
    },);

    expect(created.status,).toBe(201,);
    expect(created.data!.status,).toBe("pending",);
    const scheduledId = created.data!.id;

    const listed = await authorApi.get<ScheduledMessage[]>(`/api/v1/chats/${chatId}/scheduled`,);
    expect(listed.status,).toBe(200,);
    expect(listed.data!.some((row,) => row.id === scheduledId && row.status === "pending"),).toBe(true,);

    const first = await dispatchDue(server.db, server.config,);
    expect(first.sent,).toBeGreaterThanOrEqual(1,);
    expect(first.failed,).toBe(0,);

    const row = await server.db
      .selectFrom("scheduled_messages",)
      .select("status",)
      .where("id", "=", scheduledId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("sent",);

    expect(await findDelivered(chatId, scheduledId,),).toHaveLength(1,);

    const second = await dispatchDue(server.db, server.config,);
    expect(second.sent,).toBe(0,);
    expect(await findDelivered(chatId, scheduledId,),).toHaveLength(1,);
  });

  test("author arms a reminder, non-author cannot cancel, dispatch fires once", async () => {
    const chatId = await makeChat("Scheduled Reminder E2E",);
    const messageId = await insertMessages(
      server.db,
      chatId,
      SEED.user.id,
      MessageRole.User,
      "Remember this message",
    );

    const remindAt = new Date(Date.now() - 60_000,).toISOString();

    const created = await authorApi.post<Reminder>("/api/v1/reminders", {
      messageId,
      remindAt,
    },);

    expect(created.status,).toBe(201,);
    expect(created.data!.userId,).toBe(SEED.user.id,);
    const reminderId = created.data!.id;

    const listed = await authorApi.get<Reminder[]>("/api/v1/reminders",);
    expect(listed.status,).toBe(200,);
    expect(listed.data!.some((row,) => row.id === reminderId),).toBe(true,);

    const denied = await participantApi.del(`/api/v1/reminders/${reminderId}`,);
    expect(denied.status,).toBe(404,);
    const stillArmed = await server.db
      .selectFrom("message_reminders",)
      .select("id",)
      .where("id", "=", reminderId,)
      .executeTakeFirst();

    expect(stillArmed?.id,).toBe(reminderId,);

    const first = await dispatchDue(server.db, server.config,);
    expect(first.reminded,).toBe(1,);
    expect(first.failed,).toBe(0,);

    const notifications = await server.db
      .selectFrom("notifications",)
      .selectAll()
      .where("user_id", "=", SEED.user.id,)
      .where("type", "=", NotificationType.System,)
      .execute();

    const matching = notifications.filter((row,) => {
      try {
        const parsed = JSON.parse(row.data ?? "null",) as { messageId?: string; chatId?: string } | null;
        return parsed?.messageId === messageId && parsed?.chatId === chatId;
      } catch {
        return false;
      }
    },);

    expect(matching,).toHaveLength(1,);

    const gone = await server.db
      .selectFrom("message_reminders",)
      .select("id",)
      .where("id", "=", reminderId,)
      .executeTakeFirst();

    expect(gone,).toBeUndefined();

    const second = await dispatchDue(server.db, server.config,);
    expect(second.reminded,).toBe(0,);
    const notificationsAfter = await server.db
      .selectFrom("notifications",)
      .selectAll()
      .where("user_id", "=", SEED.user.id,)
      .where("type", "=", NotificationType.System,)
      .execute();

    const matchingAfter = notificationsAfter.filter((row,) => {
      try {
        const parsed = JSON.parse(row.data ?? "null",) as { messageId?: string; chatId?: string } | null;
        return parsed?.messageId === messageId && parsed?.chatId === chatId;
      } catch {
        return false;
      }
    },);

    expect(matchingAfter,).toHaveLength(1,);
  });

  test("cancel branch: non-author denied, author cancels and dispatch never sends", async () => {
    const chatId = await makeChat("Scheduled Cancel E2E",);
    const sendAt = new Date(Date.now() + 3_600_000,).toISOString();

    const created = await authorApi.post<ScheduledMessage>(`/api/v1/chats/${chatId}/scheduled`, {
      body: "Never send me",
      sendAt,
    },);

    expect(created.status,).toBe(201,);
    const scheduledId = created.data!.id;

    const nonAuthor = await participantApi.del(
      `/api/v1/chats/${chatId}/scheduled/${scheduledId}`,
    );

    expect(nonAuthor.status,).toBe(404,);
    const untouched = await server.db
      .selectFrom("scheduled_messages",)
      .select("status",)
      .where("id", "=", scheduledId,)
      .executeTakeFirst();

    expect(untouched?.status,).toBe("pending",);

    const canceled = await authorApi.del<{ ok: boolean; canceled: boolean }>(
      `/api/v1/chats/${chatId}/scheduled/${scheduledId}`,
    );

    expect(canceled.status,).toBe(200,);
    expect(canceled.data?.ok,).toBe(true,);
    expect(canceled.data?.canceled,).toBe(true,);

    const row = await server.db
      .selectFrom("scheduled_messages",)
      .select("status",)
      .where("id", "=", scheduledId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("canceled",);

    // Dispatch past the row's sendAt: a cancelled row must never be selected.
    const later = new Date(Date.now() + 7_200_000,);
    const summary = await dispatchDue(server.db, server.config, { now: later, },);
    expect(summary.sent,).toBe(0,);
    expect(summary.failed,).toBe(0,);
    expect(await findDelivered(chatId, scheduledId,),).toHaveLength(0,);
  });
});
