/**
 * Route tests for actor-memories carry endpoints — per-chat inclusion.
 *
 * POST /:id/carry creates a chat-scoped copy of a memory; POST
 * /carry-except converts a full-carry chat to selective by copying every
 * memory except the excluded one (skipping rows already carried).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { actorMemoriesRoutes, } from "./actor-memories";

const mockConfig = {} as Config;

/**
 * @param db
 * @param userId
 * @param userRole
 */
function createApp(db: Kysely<DB>, userId: string | null, userRole: string | null,): Elysia {
  return new Elysia({ name: "test-memories-carry", },)
    .derive(() => ({ userId, userRole, }))
    .use(actorMemoriesRoutes({ database: db, config: mockConfig, },),) as unknown as Elysia;
}

describe("actorMemoriesRoutes — carry endpoints", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };
  let actorId: string;
  const userId = uid();
  const chatId = uid();
  const outsiderId = uid();
  const foreignChatId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
    await db
      .insertInto("users",)
      .values({
        id: userId,
        username: `u-${userId}`,
        display_name: "Test User",
        role: "user",
        status: "active",
        settings: "{}",
      },)
      .execute();

    actorId = uid();
    await db
      .insertInto("actors",)
      .values({
        id: actorId,
        actor_type: "character",
        display_name: "Test Character",
        user_id: userId,
        owner_id: userId,
        agent_type: "ai",
        settings: "{}",
        import_spec: "{}",
      },)
      .execute();

    await insertChats(db, "Carry Chat", userId, { id: chatId, } as never,);
    await db
      .insertInto("users",)
      .values({
        id: outsiderId,
        username: `u-${outsiderId}`,
        display_name: "Other User",
        role: "user",
        status: "active",
        settings: "{}",
      },)
      .execute();

    await insertChats(db, "Foreign Chat", outsiderId, { id: foreignChatId, } as never,);
    for (const [id, content,] of [["mem-a", "alpha",], ["mem-b", "beta",], ["mem-c", "gamma",],] as const) {
      await db
        .insertInto("actor_memories",)
        .values({
          id,
          actor_id: actorId,
          content,
          memory_type: "episodic",
          confidence: 1,
          importance: 1,
          keywords: "[]",
          source_message_ids: "[]",
          scope: "character",
          pinned: "unpinned",
          created_at: "2024-01-01T00:00:00Z",
          updated_at: "2024-01-01T00:00:00Z",
        },)
        .execute();
    }
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("carry creates a chat-scoped copy with the source content", async () => {
    const res = await createApp(db, userId, "user",).handle(
      new Request(`http://localhost/api/actors/${actorId}/memories/mem-a/carry`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ chatId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const copies = await db
      .selectFrom("actor_memories",)
      .selectAll()
      .where("source_chat_id", "=", chatId,)
      .execute();

    expect(copies,).toHaveLength(1,);
    expect(copies[0]?.content,).toBe("alpha",);
    expect(copies[0]?.actor_id,).toBe(actorId,);
    expect(copies[0]?.id,).not.toBe("mem-a",);
  });

  // Regression: `carry` had no idempotence guard, so a double-click or retry
  // stacked a second identical chat-scoped copy of the same memory — and each
  // copy is injected verbatim into that chat's prompt. `carry-except` already
  // deduped by content; `carry` now shares the guard.
  test("carrying the same memory twice does not stack duplicate copies", async () => {
    const carry = () =>
      createApp(db, userId, "user",).handle(
        new Request(`http://localhost/api/actors/${actorId}/memories/mem-a/carry`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ chatId, },),
        },),
      );

    expect((await carry()).status,).toBe(200,);
    expect((await carry()).status,).toBe(200,);

    const copies = await db
      .selectFrom("actor_memories",)
      .selectAll()
      .where("source_chat_id", "=", chatId,)
      .where("content", "=", "alpha",)
      .execute();

    expect(copies,).toHaveLength(1,);
  });

  test("carry-except copies every memory except the excluded and already-carried ones", async () => {
    const res = await createApp(db, userId, "user",).handle(
      new Request(`http://localhost/api/actors/${actorId}/memories/carry-except`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ chatId, excludeId: "mem-b", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { carried: number };
    // mem-a already carried for this chat; mem-b excluded → only mem-c copies.
    expect(body.carried,).toBe(1,);
    const copies = await db
      .selectFrom("actor_memories",)
      .select(["content", "source_chat_id",],)
      .where("source_chat_id", "=", chatId,)
      .execute();

    expect(copies.map((c,) => c.content).sort((a, b,) => a.localeCompare(b,)),).toEqual(["alpha", "gamma",],);
  });

  test("a failing insert mid-carry rolls the whole carry-except back", async () => {
    const app = createApp(db, userId, "user",);
    const actor = uid();
    await insertActors(db, "Carry Fail Actor", {
      id: actor,
      user_id: userId,
    } as never,);

    const memA = uid();
    const memB = uid();
    for (const [id, content,] of [[memA, "carry-fail-a",], [memB, "carry-fail-b",],] as const) {
      await db.insertInto("actor_memories",).values({
        id,
        actor_id: actor,
        content,
        source_chat_id: null,
      } as never,).execute();
    }

    // Deterministic mid-loop failure: the second copy's generated id
    // collides with a pre-seeded row, tripping the UNIQUE constraint after
    // the first copy already inserted.
    const secondCopyId = uid();
    await db.insertInto("actor_memories",).values({
      id: secondCopyId,
      actor_id: actor,
      content: "collision-seed",
      source_chat_id: null,
    } as never,).execute();

    const realUuid = globalThis.crypto.randomUUID.bind(globalThis.crypto,);
    let call = 0;
    globalThis.crypto.randomUUID = (): `${string}-${string}-${string}-${string}-${string}` => {
      call += 1;
      return (call === 2 ? secondCopyId : realUuid()) as `${string}-${string}-${string}-${string}-${string}`;
    };

    try {
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actor}/memories/carry-except`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ chatId, excludeId: uid(), },),
        },),
      );

      expect(res.status,).toBeGreaterThanOrEqual(500,);
      // Rollback: neither copy survives, and the sources are untouched.
      const copies = await db
        .selectFrom("actor_memories",)
        .selectAll()
        .where("actor_id", "=", actor,)
        .where("source_chat_id", "=", chatId,)
        .execute();

      expect(copies,).toEqual([],);
      const sources = await db
        .selectFrom("actor_memories",)
        .selectAll()
        .where("actor_id", "=", actor,)
        .where("source_chat_id", "is", null,)
        .execute();

      expect(sources,).toHaveLength(3,);
    } finally {
      globalThis.crypto.randomUUID = realUuid;
    }
  });

  test("carry on behalf of a non-owner returns 404", async () => {
    const res = await createApp(db, uid(), "user",).handle(
      new Request(`http://localhost/api/actors/${actorId}/memories/mem-a/carry`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ chatId, },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("carry endpoints deny a foreign private chat and write no copies", async () => {
    const requests = [
      {
        url: `http://localhost/api/actors/${actorId}/memories/mem-a/carry`,
        body: { chatId: foreignChatId, },
      },
      {
        url: `http://localhost/api/actors/${actorId}/memories/carry-except`,
        body: { chatId: foreignChatId, excludeId: "mem-b", },
      },
    ];

    for (const request of requests) {
      const res = await createApp(db, userId, "user",).handle(
        new Request(request.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(request.body,),
        },),
      );

      expect([403, 404,],).toContain(res.status,);
    }

    const copies = await db
      .selectFrom("actor_memories",)
      .select("id",)
      .where("source_chat_id", "=", foreignChatId,)
      .execute();

    expect(copies,).toHaveLength(0,);
  });

  test("carry endpoints return 4xx for an unknown chat id", async () => {
    const unknownChatId = uid();
    const requests = [
      {
        url: `http://localhost/api/actors/${actorId}/memories/mem-a/carry`,
        body: { chatId: unknownChatId, },
      },
      {
        url: `http://localhost/api/actors/${actorId}/memories/carry-except`,
        body: { chatId: unknownChatId, excludeId: "mem-b", },
      },
    ];

    for (const request of requests) {
      const res = await createApp(db, userId, "user",).handle(
        new Request(request.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(request.body,),
        },),
      );

      expect(res.status,).toBeGreaterThanOrEqual(400,);
      expect(res.status,).toBeLessThan(500,);
    }

    const copies = await db
      .selectFrom("actor_memories",)
      .select("id",)
      .where("source_chat_id", "=", unknownChatId,)
      .execute();

    expect(copies,).toHaveLength(0,);
  });

  test("carry endpoints deny a public-chat non-member and write no copies", async () => {
    // Public chat: checkChatAccess passes for the memory owner, so the
    // denial below is provably the membership gate.
    const publicChatId = uid();
    await insertChats(db, "Public Carry Chat", outsiderId, { id: publicChatId, } as never,);
    await db
      .updateTable("chats",)
      .set({ visibility: "public", },)
      .where("id", "=", publicChatId,)
      .execute();

    const requests = [
      {
        url: `http://localhost/api/actors/${actorId}/memories/mem-a/carry`,
        body: { chatId: publicChatId, },
      },
      {
        url: `http://localhost/api/actors/${actorId}/memories/carry-except`,
        body: { chatId: publicChatId, excludeId: "mem-b", },
      },
    ];

    for (const request of requests) {
      const res = await createApp(db, userId, "user",).handle(
        new Request(request.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(request.body,),
        },),
      );

      expect(res.status,).toBe(404,);
    }

    const copies = await db
      .selectFrom("actor_memories",)
      .select("id",)
      .where("source_chat_id", "=", publicChatId,)
      .execute();

    expect(copies,).toHaveLength(0,);
  });

  test("carry still works for a chat participant (membership passes)", async () => {
    const memberChatId = uid();
    await insertChats(db, "Member Carry Chat", outsiderId, { id: memberChatId, } as never,);
    await db
      .insertInto("actors",)
      .values({
        id: userId,
        actor_type: "user",
        display_name: "Carry User",
        user_id: userId,
        owner_id: userId,
        agent_type: "none",
        settings: "{}",
        import_spec: "{}",
      },)
      .execute();

    await insertChatParticipants(db, memberChatId, userId, {} as never,);

    const res = await createApp(db, userId, "user",).handle(
      new Request(`http://localhost/api/actors/${actorId}/memories/mem-b/carry`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ chatId: memberChatId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const copies = await db
      .selectFrom("actor_memories",)
      .select("id",)
      .where("source_chat_id", "=", memberChatId,)
      .execute();

    expect(copies,).toHaveLength(1,);
  });
});
