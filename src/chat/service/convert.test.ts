/**
 * Tests for `convertChatToGroup`: roster promotion is per distinct speaker,
 * existing participant rows are untouched, and a second conversion conflicts.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { convertChatToGroup, } from "./convert";

describe("convertChatToGroup", () => {
  let db: Kysely<DB>;
  const ownerId = crypto.randomUUID();
  const chatId = crypto.randomUUID();
  const charId = crypto.randomUUID();
  const secondCharId = crypto.randomUUID();

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, "owner", ownerId, { id: ownerId, } as never,);
    await insertActors(db, "owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(db, "Char", { id: charId, actor_type: "character", owner_id: ownerId, } as never,);
    await insertActors(db, "Second", { id: secondCharId, actor_type: "character", owner_id: ownerId, } as never,);
    await insertChats(db, "Solo", ownerId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner", } as never,);
    // Already on the roster: its row must be kept, not duplicated.
    await insertChatParticipants(db, chatId, charId, { role_in_chat: "member", } as never,);
    // Char speaks twice, Second once, the user once.
    await insertMessages(db, chatId, charId, MessageRole.Character, "one",);
    await insertMessages(db, chatId, charId, MessageRole.Character, "two",);
    await insertMessages(db, chatId, secondCharId, MessageRole.Character, "hello",);
    await insertMessages(db, chatId, ownerId, MessageRole.User, "hi",);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("promotes each distinct non-user speaker once and flips the chat type", async () => {
    const result = await convertChatToGroup(db, chatId, ownerId, null,);
    expect(result,).toEqual({ ok: true, chatId, addedParticipantIds: [secondCharId,], },);

    const chat = await db.selectFrom("chats",).select("type",).where("id", "=", chatId,).executeTakeFirst();
    expect(chat?.type,).toBe("group",);

    const participants = await db
      .selectFrom("chat_participants",)
      .select(["actor_id", "role_in_chat",],)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(participants.filter((p,) => p.actor_id === charId),).toHaveLength(1,);
    expect(participants.find((p,) => p.actor_id === ownerId)?.role_in_chat,).toBe("owner",);

    const again = await convertChatToGroup(db, chatId, ownerId, null,);
    expect(again,).toEqual({ code: "conflict", message: "Chat is already a group chat", },);
  });
});
