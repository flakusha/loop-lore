// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createTestDb, } from "../../test-utils/create-test-db";
import { loadGroupParticipantIds, } from "./prompt-participants";

async function seedChat(db: Awaited<ReturnType<typeof createTestDb>>["db"], chatId: string,): Promise<void> {
  await db.insertInto("users",).values({
    id: "u-1",
    username: "u",
    display_name: "U",
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();

  await db.insertInto("chats",).values({
    id: chatId,
    name: "Chat",
    type: "group",
    mode: "group",
    created_by: "u-1",
  },).execute();
}

async function seedActor(
  db: Awaited<ReturnType<typeof createTestDb>>["db"],
  id: string,
  actorType = "character",
): Promise<void> {
  await db.insertInto("actors",).values({
    id,
    actor_type: actorType,
    display_name: id,
    agent_type: "ai",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  } as never,).execute();
}

async function addParticipant(
  db: Awaited<ReturnType<typeof createTestDb>>["db"],
  chatId: string,
  actorId: string,
): Promise<void> {
  await db.insertInto("chat_participants",).values({ chat_id: chatId, actor_id: actorId, },).execute();
}

describe("loadGroupParticipantIds", () => {
  test("returns other non-user participants and excludes users and the generating actor", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedChat(db, "chat-g",);
      await seedActor(db, "actor-self",);
      await seedActor(db, "actor-other",);
      await seedActor(db, "actor-user", "user",);
      await addParticipant(db, "chat-g", "actor-self",);
      await addParticipant(db, "chat-g", "actor-other",);
      await addParticipant(db, "chat-g", "actor-user",);

      expect(await loadGroupParticipantIds(db, "chat-g", "actor-self", true,),).toEqual(["actor-other",],);
    } finally {
      sqlite.close();
    }
  });

  test("returns undefined for non-group chats without querying participants", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedChat(db, "chat-d",);
      await seedActor(db, "actor-self",);
      await seedActor(db, "actor-other",);
      await addParticipant(db, "chat-d", "actor-self",);
      await addParticipant(db, "chat-d", "actor-other",);

      expect(await loadGroupParticipantIds(db, "chat-d", "actor-self", false,),).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });
});
