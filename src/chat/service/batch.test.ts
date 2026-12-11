/**
 * Tests for batch chat operations (archive / delete / export).
 *
 * All three functions scope to chats where the user holds an owners-set
 * row (`chat_owners` membership): foreign chats are never touched, and
 * empty ownership yields empty results.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorMemories,
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { batchArchiveChats, batchDeleteChats, batchExportChats, } from "./batch";

describe("batch chat operations", () => {
  let db: Kysely<DB>;
  const ownerId: string = crypto.randomUUID();
  const otherId: string = crypto.randomUUID();
  const ownerActorId: string = crypto.randomUUID();
  const otherActorId: string = crypto.randomUUID();
  const ownedChat = crypto.randomUUID();
  const ownedChat2 = crypto.randomUUID();
  const foreignChat = crypto.randomUUID();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `other-${otherId}`, "Other", { id: otherId, } as never,);
    await insertActors(db, "Owner Actor", { id: ownerActorId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(db, "Other Actor", { id: otherActorId, user_id: otherId, owner_id: otherId, } as never,);

    await insertChats(db, "Owned", ownerId, { id: ownedChat, } as never,);
    await insertChats(db, "Owned 2", ownerId, { id: ownedChat2, } as never,);
    await insertChats(db, "Foreign", otherId, { id: foreignChat, } as never,);

    await insertChatParticipants(db, ownedChat, ownerActorId, {},);
    await insertChatParticipants(db, foreignChat, otherActorId, {},);

    await insertMessages(db, ownedChat, ownerActorId, MessageRole.User, "owned msg", {},);
    await insertMessages(db, foreignChat, otherActorId, MessageRole.User, "foreign msg", {},);
    await insertActorMemories(db, ownerActorId, "memory from owned chat", {
      source_chat_id: ownedChat,
    },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  describe("batchArchiveChats", () => {
    test("archives owned chats and returns their ids", async () => {
      const archived = await batchArchiveChats(db, [ownedChat, ownedChat2,], ownerId,);
      expect([...archived,].sort(),).toEqual([ownedChat, ownedChat2,].sort(),);

      const rows = await db
        .selectFrom("chats",)
        .select(["id", "is_pinned",],)
        .where("id", "in", [ownedChat, ownedChat2,],)
        .execute();

      for (const row of rows) {
        expect(row.is_pinned,).toBe("archived",);
      }
    });

    test("skips chats owned by other users", async () => {
      const archived = await batchArchiveChats(db, [foreignChat,], ownerId,);
      expect(archived,).toEqual([],);

      const row = await db
        .selectFrom("chats",)
        .select("is_pinned",)
        .where("id", "=", foreignChat,)
        .executeTakeFirst();

      expect(row?.is_pinned,).not.toBe("archived",);
    });

    test("returns empty for an empty id list", async () => {
      const archived = await batchArchiveChats(db, [], ownerId,);
      expect(archived,).toEqual([],);
    });
  });

  describe("batchDeleteChats", () => {
    test("deletes owned chats with their messages, participants, and carried memories", async () => {
      const deleted = await batchDeleteChats(db, [ownedChat,], ownerId,);
      expect(deleted,).toBe(1,);

      expect(await chatExists(db, ownedChat,),).toBe(false,);
      expect(await countRows(db, "messages", "chat_id", ownedChat,),).toBe(0,);
      expect(await countRows(db, "chat_participants", "chat_id", ownedChat,),).toBe(0,);
      expect(await countRows(db, "actor_memories", "source_chat_id", ownedChat,),).toBe(0,);
    });

    test("leaves foreign chats untouched and returns 0", async () => {
      const deleted = await batchDeleteChats(db, [foreignChat,], ownerId,);
      expect(deleted,).toBe(0,);
      expect(await chatExists(db, foreignChat,),).toBe(true,);
    });
  });

  describe("batchExportChats", () => {
    test("returns null when none of the chats are owned", async () => {
      const exported = await batchExportChats(db, [foreignChat,], ownerId,);
      expect(exported,).toBeNull();
    });

    test("exports owned chats with messages and participants", async () => {
      const exported = await batchExportChats(db, [ownedChat2,], ownerId,);
      expect(exported,).not.toBeNull();
      expect(exported,).toHaveLength(1,);

      const entry = exported?.[0];
      expect(entry?.chat,).toBeDefined();
      expect((entry?.chat as { id: string }).id,).toBe(ownedChat2,);
      expect(entry?.messages,).toBeInstanceOf(Array,);
      expect(entry?.participants,).toBeInstanceOf(Array,);
    });

    test("ignores foreign chats in a mixed id list", async () => {
      const exported = await batchExportChats(db, [ownedChat2, foreignChat,], ownerId,);
      expect(exported,).not.toBeNull();
      expect(exported,).toHaveLength(1,);
      expect((exported?.[0]?.chat as { id: string }).id,).toBe(ownedChat2,);
    });
  });

  describe("batchExportChats — query budget", () => {
    test("issues ≤3 queries regardless of chat count (no N+1)", async () => {
      // Insert many owned chats plus messages and participants for each.
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const id = crypto.randomUUID();
        ids.push(id,);
        await insertChats(db, `Bulk ${i}`, ownerId, { id, } as never,);
        await insertChatParticipants(db, id, ownerActorId, {},);
        await insertMessages(db, id, ownerActorId, MessageRole.User, `bulk msg ${i}`, {},);
      }

      // Wrap db.selectFrom to count calls. Kysely's chainable API means we
      // only need to intercept the entry point to count every query.
      const dbTyped = db as unknown as { selectFrom: (...args: unknown[]) => unknown };
      const originalSelectFrom = dbTyped.selectFrom.bind(db,);
      let queryCount = 0;
      dbTyped.selectFrom = ((...args: unknown[]) => {
        queryCount++;
        return originalSelectFrom(...args,);
      }) as typeof dbTyped.selectFrom;

      try {
        await batchExportChats(db, ids, ownerId,);
      } finally {
        dbTyped.selectFrom = originalSelectFrom as typeof dbTyped.selectFrom;
      }

      // Three queries total: owned chats + messages + chat_participants.
      expect(queryCount,).toBeLessThanOrEqual(3,);
      expect(queryCount,).toBe(3,);
    });
  });
});

describe("batchDeleteChats — 500-id chunk boundary", () => {
  test("deletes >500 owned chats with a bounded query count", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const ownerId = crypto.randomUUID();
      await insertUsers(db, `chunk-owner-${ownerId}`, "Chunk Owner", { id: ownerId, } as never,);
      const ids = Array.from({ length: 501, }, () => crypto.randomUUID(),);
      await db
        .insertInto("chats",)
        .values(ids.map((id,) => ({ id, name: "chunked", created_by: ownerId, })),)
        .execute();

      await db
        .insertInto("chat_owners",)
        .values(ids.map((id,) => ({ id: crypto.randomUUID(), chat_id: id, user_id: ownerId, })),)
        .execute();

      let queryCount = 0;
      const counted = db.withPlugin({
        transformQuery: (args,) => {
          queryCount++;
          return args.node;
        },
        transformResult: async (args,) => args.result,
      },);

      expect(await batchDeleteChats(counted, ids, ownerId,),).toBe(501,);
      // One fixed statement set per 500-id chunk (the full FK-safe cascade),
      // never one statement per chat.
      expect(queryCount,).toBeLessThanOrEqual(60,);

      const remaining = await db
        .selectFrom("chats",)
        .select("id",)
        .where("id", "in", ids,)
        .execute();

      expect(remaining,).toEqual([],);
    } finally {
      sqlite.close();
    }
  });
});

/**
 * @param db
 * @param chatId
 */
async function chatExists(db: Kysely<DB>, chatId: string,): Promise<boolean> {
  const row = await db.selectFrom("chats",).select("id",).where("id", "=", chatId,).executeTakeFirst();
  return row !== undefined;
}

/**
 * @param db
 * @param table
 * @param column
 * @param value
 */
async function countRows(
  db: Kysely<DB>,
  table: "messages" | "chat_participants" | "actor_memories",
  column: "chat_id" | "source_chat_id",
  value: string,
): Promise<number> {
  const row = await db
    .selectFrom(table,)
    .select(db.fn.countAll().as("count",),)
    .where(column, "=", value,)
    .executeTakeFirst();

  return Number(row?.count ?? 0,);
}

describe("batchDeleteChats — FK-owned children", () => {
  test("deletes owned chats that hold world-state snapshots and branches", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const ownerId = crypto.randomUUID();
      const chatId = crypto.randomUUID();
      const messageId = crypto.randomUUID();
      const worldId = crypto.randomUUID();
      await insertUsers(db, `fk-owner-${ownerId}`, "FK Owner", { id: ownerId, } as never,);
      await insertActors(db, "FK Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
      await insertWorlds(db, ownerId, "fk-world", { id: worldId, } as never,);
      await insertChats(db, "FK Chat", ownerId, { id: chatId, } as never,);
      await insertMessages(db, chatId, ownerId, MessageRole.User, "fk msg", { id: messageId, },);
      await db
        .insertInto("world_states",)
        .values({
          id: crypto.randomUUID(),
          world_id: worldId,
          trigger_message_id: messageId,
          snapshot: "{}",
        } as never,)
        .execute();

      await db
        .insertInto("chat_branches",)
        .values({ id: crypto.randomUUID(), chat_id: chatId, parent_message_id: messageId, name: "alt", } as never,)
        .execute();

      expect(await batchDeleteChats(db, [chatId,], ownerId,),).toBe(1,);
      expect(await db.selectFrom("chats",).select("id",).where("id", "=", chatId,).executeTakeFirst(),).toBeUndefined();
      expect(
        await db.selectFrom("world_states",).select("id",).where("trigger_message_id", "=", messageId,).execute(),
      ).toHaveLength(0,);
    } finally {
      sqlite.close();
    }
  });
});
