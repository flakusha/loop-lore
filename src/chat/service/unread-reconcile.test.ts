// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for the nightly unread/visible-counter self-heal
 * (`chat.unread-reconcile` cron pass). Counters are trigger-maintained
 * (migration 005_chat), so fresh inserts produce a correct baseline; each
 * drift case seeds the drift by writing the counter columns directly.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageRole, MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { runUnreadReconcile, } from "./unread-reconcile";

describe("runUnreadReconcile", () => {
  let db: Kysely<DB>;
  const userId = crypto.randomUUID();
  const actorId = crypto.randomUUID();

  beforeEach(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: userId, } as never,);
    await insertActors(db, "Actor", { id: actorId, } as never,);
  },);

  afterEach(async () => {
    await destroyTestDb({ db, } as never,);
  },);

  /** Chat with `visibleCount` visible and `hiddenCount` hidden messages; returns its id. */
  async function seedChat(visibleCount: number, hiddenCount = 0,): Promise<string> {
    const chatId = await insertChats(db, "Chat", userId,);
    const base = "2030-01-01 00:00:";
    for (let i = 0; i < visibleCount; i++) {
      await insertMessages(db, chatId, actorId, MessageRole.Assistant, `m${i}`, {
        visibility: MessageVisibility.Visible,
        created_at: `${base}${String(i,).padStart(2, "0",)}`,
      },);
    }

    for (let i = 0; i < hiddenCount; i++) {
      await insertMessages(db, chatId, actorId, MessageRole.Assistant, `h${i}`, {
        visibility: MessageVisibility.HiddenByUser,
        created_at: `${base}${String(50 + i,).padStart(2, "0",)}`,
      },);
    }

    return chatId;
  }

  /** Counter snapshot of one chat + its participants, for before/after comparison. */
  async function snapshot(chatId: string,): Promise<{
    visible_message_count: number;
    participants: {
      actor_id: string;
      unread_count: number;
      last_read_message_id: string | null;
      last_read_created_at: string | null;
    }[];
  }> {
    const chat = await db
      .selectFrom("chats",)
      .select("visible_message_count",)
      .where("id", "=", chatId,)
      .executeTakeFirstOrThrow();

    const participants = await db
      .selectFrom("chat_participants",)
      .select(["actor_id", "unread_count", "last_read_message_id", "last_read_created_at",],)
      .where("chat_id", "=", chatId,)
      .orderBy("actor_id",)
      .execute();

    return { visible_message_count: chat.visible_message_count, participants, };
  }

  test("no drift: summary is zero and no row changes", async () => {
    // Covers: chats-drift SELECT and participants-drift SELECT both count 0;
    // both WHERE-clamped UPDATEs therefore touch no rows.
    const chatId = await seedChat(2,);
    await insertChatParticipants(db, chatId, actorId, { unread_count: 2, },);

    const before = await snapshot(chatId,);
    const summary = await runUnreadReconcile(db,);
    const after = await snapshot(chatId,);

    expect(summary,).toEqual({ chats: 0, participants: 0, },);
    expect(after,).toEqual(before,);
  });

  test("drifted chats.visible_message_count is corrected high and low", async () => {
    // Covers: chats-drift SELECT (counts both) + chats counter UPDATE.
    // Trigger-maintained truth after seeding is 2 visible / 0 visible.
    const highChat = await seedChat(2,);
    const lowChat = await seedChat(0, 1,);
    await db.updateTable("chats",).set({ visible_message_count: 99, },).where("id", "=", highChat,).execute();
    await db.updateTable("chats",).set({ visible_message_count: 5, },).where("id", "=", lowChat,).execute();

    const summary = await runUnreadReconcile(db,);

    expect(summary.chats,).toBe(2,);
    expect((await snapshot(highChat,)).visible_message_count,).toBe(2,);
    expect((await snapshot(lowChat,)).visible_message_count,).toBe(0,);
  });

  test("stale participant unread_count is recomputed from the watermark", async () => {
    // Covers: participants-drift SELECT + participants counter UPDATE with a
    // live watermark: only messages newer than last_read_created_at count.
    const chatId = await seedChat(2,);
    const first = await db
      .selectFrom("messages",)
      .select(["id", "created_at",],)
      .where("chat_id", "=", chatId,)
      .orderBy("created_at", "asc",)
      .executeTakeFirstOrThrow();

    await insertChatParticipants(db, chatId, actorId, {
      last_read_message_id: first.id,
      last_read_created_at: first.created_at,
      // Stale: watermark read message 1 of 2, counter must be 1.
      unread_count: 0,
    },);

    const summary = await runUnreadReconcile(db,);

    expect(summary.participants,).toBe(1,);
    expect((await snapshot(chatId,)).participants[0]?.unread_count,).toBe(1,);
  });

  test("dangling last-read watermark is nulled and recount counts all visible", async () => {
    // Covers: watermark refresh UPDATE (runs before the unread predicate),
    // then the participants drift SELECT + UPDATE with NULL watermark.
    const chatId = await seedChat(2,);
    const ghostId = crypto.randomUUID();
    await insertChatParticipants(db, chatId, actorId, {
      last_read_message_id: ghostId,
      last_read_created_at: "2029-01-01 00:00:00",
      unread_count: 0,
    },);

    const summary = await runUnreadReconcile(db,);
    const participant = (await snapshot(chatId,)).participants[0];

    expect(summary.participants,).toBe(1,);
    expect(participant?.last_read_message_id,).toBe(ghostId,);
    expect(participant?.last_read_created_at,).toBeNull();
    // NULL watermark -> all visible messages count as unread.
    expect(participant?.unread_count,).toBe(2,);
  });

  test("reconcile nulls a stale watermark for a missing message and never bumps updated_at", async () => {
    // Pins the intended contract: (1) the watermark refresh derives
    // last_read_created_at from the referenced message's created_at and
    // NULLs a stale non-NULL value when the message is missing — the
    // dangling case; (2) the reconcile UPDATEs deliberately do not bump
    // updated_at (chats here; chat_participants has no such column).
    const chatId = await seedChat(2,);
    await insertChatParticipants(db, chatId, actorId, {
      last_read_message_id: crypto.randomUUID(),
      last_read_created_at: "2029-01-01 00:00:00",
      unread_count: 0,
    },);

    // Seed visible-counter drift so the chats UPDATE really fires.
    await db.updateTable("chats",).set({
      visible_message_count: 99,
      updated_at: "2020-01-01 00:00:00",
    },).where("id", "=", chatId,).execute();

    const summary = await runUnreadReconcile(db,);
    const participant = (await snapshot(chatId,)).participants[0];

    expect(summary.participants,).toBe(1,);
    expect(participant?.last_read_created_at,).toBeNull();
    const chat = await db
      .selectFrom("chats",)
      .select(["visible_message_count", "updated_at",],)
      .where("id", "=", chatId,)
      .executeTakeFirstOrThrow();

    expect(chat.visible_message_count,).toBe(2,);
    expect(chat.updated_at,).toBe("2020-01-01 00:00:00",);
  });

  test("second pass after correction is a no-op", async () => {
    const chatId = await seedChat(2,);
    await insertChatParticipants(db, chatId, actorId,);
    await db.updateTable("chats",).set({ visible_message_count: 42, },).where("id", "=", chatId,).execute();
    await db.updateTable("chat_participants",).set({ unread_count: 42, },).where("chat_id", "=", chatId,).execute();

    const first = await runUnreadReconcile(db,);
    const afterFirst = await snapshot(chatId,);
    const second = await runUnreadReconcile(db,);
    const afterSecond = await snapshot(chatId,);

    expect(first,).toEqual({ chats: 1, participants: 1, },);
    expect(second,).toEqual({ chats: 0, participants: 0, },);
    expect(afterSecond,).toEqual(afterFirst,);
  });

  test("non-drifted rows next to drifted ones are untouched", async () => {
    // Covers: WHERE clamp on both UPDATEs — only drifted rows are written.
    const drifted = await seedChat(2,);
    const healthy = await seedChat(3,);
    await insertChatParticipants(db, drifted, actorId,);
    const healthyUserId = crypto.randomUUID();
    const healthyActorId = crypto.randomUUID();
    await insertUsers(db, "peer", "Peer", { id: healthyUserId, } as never,);
    await insertActors(db, "PeerActor", { id: healthyActorId, user_id: healthyUserId, } as never,);
    // Both participants start at counter 0; seed the true count (NULL watermark).
    await insertChatParticipants(db, healthy, actorId, { unread_count: 3, },);
    await insertChatParticipants(db, healthy, healthyActorId, { unread_count: 3, },);
    await db.updateTable("chats",).set({ visible_message_count: 7, },).where("id", "=", drifted,).execute();
    await db.updateTable("chat_participants",).set({ unread_count: 7, },).where("chat_id", "=", drifted,).execute();

    const healthyBefore = await snapshot(healthy,);
    const summary = await runUnreadReconcile(db,);
    const healthyAfter = await snapshot(healthy,);

    expect(summary,).toEqual({ chats: 1, participants: 1, },);
    expect(healthyAfter,).toEqual(healthyBefore,);
  });
});
