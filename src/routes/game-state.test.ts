// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for game-state routes — latest snapshot, history, auth, limits.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { MessageRole, MessageStatus, MessageVisibility, } from "../db/enums";
import type { DB, } from "../db/schema";
import type { GameState, } from "../game-state/analyze";
import { extractAndStore, } from "../game-state/service";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertGameStates,
  insertLocations,
  insertMapZones,
  insertMessages,
  insertWorldMaps,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { gameStateRoutes, } from "./game-state";

function block(json: unknown,): string {
  return ["```game-state", JSON.stringify(json,), "```",].join("\n",);
}

function snapshot(entities: GameState["entities"],): Record<string, unknown> {
  return { grid: { width: 10, height: 10, }, entities, };
}

function entity(id: string, x: number, y: number,): GameState["entities"][number] {
  return { id, name: `entity-${id}`, kind: "npc", x, y, };
}

function createApp(
  db: Kysely<DB>,
  userId: string | null,
  userRole: string | null = "user",
): Elysia {
  return new Elysia({ name: "test-game-state", },)
    .derive(() => ({ userId, userRole, sessionId: null, }))
    .use(gameStateRoutes({ database: db, }, "/api",),) as unknown as Elysia;
}

/** Seed `count` game-state rows for the chat, moving the hero each time. */
async function seedStates(db: Kysely<DB>, chatId: string, count: number,): Promise<void> {
  for (let i = 0; i < count; i++) {
    const id = await extractAndStore({
      database: db,
      chatId,
      messageId: null,
      content: block(snapshot([entity("hero", i, i,),],),),
    },);

    if (id === null) { throw new Error(`seed row ${i} failed`,); }
  }
}

describe("gameStateRoutes", () => {
  let db: Kysely<DB>;
  const userId = uid();
  let chatId: string;
  let emptyChatId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    const testDb = await createTestDb();
    db = testDb.db;

    await db
      .insertInto("users",)
      .values({
        id: userId,
        username: `user-${userId}`,
        display_name: "Game State User",
        role: "user",
        status: "active",
        settings: "{}",
      },)
      .execute();

    await insertWorlds(db, userId, "game-state-route-world", { id: "gs-route-world", },);
    await insertLocations(db, "gs-route-world", "loc-a", { id: "loc-a", },);
    await insertLocations(db, "gs-route-world", "loc-b", { id: "loc-b", },);

    chatId = await insertChats(db, `chat-${crypto.randomUUID()}`, userId,);
    emptyChatId = await insertChats(db, `chat-empty-${crypto.randomUUID()}`, userId,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  it("GET /chats/:id/game-state returns 401 without userId", async () => {
    const app = createApp(db, null,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/game-state`,),);
    expect(res.status,).toBe(401,);
  });

  it("GET /chats/:id/game-state returns 404 for unknown chat", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${crypto.randomUUID()}/game-state`,),);
    expect(res.status,).toBe(404,);
  });

  it("GET /chats/:id/game-state returns 404 when chat has no state", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${emptyChatId}/game-state`,),);
    expect(res.status,).toBe(404,);
  });

  it("GET /chats/:id/game-state returns latest state with analysis", async () => {
    await seedStates(db, chatId, 2,);

    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/game-state`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as {
      data: { messageId: string | null; createdAt: string; state: GameState; analysis: unknown };
    };

    expect(body.data.state.grid,).toEqual({ width: 10, height: 10, },);
    expect(body.data.state.entities,).toEqual([entity("hero", 1, 1,),],);
    expect(body.data.analysis,).not.toBeNull();
    expect(body.data.createdAt,).toBeTypeOf("string",);
  });

  it("GET /chats/:id/game-state serves the grid binding of the chat world", async () => {
    const mapId = await insertWorldMaps(db, "gs-route-world", "Overworld", 20, 20, { id: "gs-route-map", },);
    await insertMapZones(db, mapId, "Gate", 4, 2, 2, 2, { id: "gs-route-zone", location_id: "loc-a", },);
    const chat = await insertChats(db, `chat-bind-${crypto.randomUUID()}`, userId, {
      world_id: "gs-route-world",
      current_location_id: "loc-a",
    },);

    await insertGameStates(db, chat, {
      state: JSON.stringify(snapshot([entity("hero", 2, 2,),],),),
      location_id: "loc-a",
    },);

    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-state`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as {
      binding: { mapId: string; originX: number; originY: number; cellSize: number } | null;
    };

    expect(body.binding,).toEqual({ mapId, originX: 0, originY: 0, cellSize: 1, },);
  });

  it("GET /chats/:id/game-state binds null for a chat without a world", async () => {
    await seedStates(db, chatId, 1,);

    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/game-state`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { binding: unknown };

    expect(body.binding,).toBeNull();
  });

  it("GET /chats/:id/game-state stops serving the old location grid", async () => {
    const chat = await insertChats(db, `chat-loc-${crypto.randomUUID()}`, userId, {
      current_location_id: "loc-a",
    },);

    await insertGameStates(db, chat, {
      state: JSON.stringify(snapshot([entity("hero", 2, 2,),],),),
      location_id: "loc-a",
    },);

    const app = createApp(db, userId,);
    const url = `http://localhost/api/chats/${chat}/game-state`;
    const before = await app.handle(new Request(url,),);
    expect(before.status,).toBe(200,);

    await db
      .updateTable("chats",)
      .set({ current_location_id: "loc-b", },)
      .where("id", "=", chat,)
      .execute();

    const stale = await app.handle(new Request(url,),);
    expect(stale.status,).toBe(404,);

    const history = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-states`,),);
    expect(history.status,).toBe(200,);
    const historyBody = (await history.json()) as { data: unknown[] };
    expect(historyBody.data,).toHaveLength(1,);

    await insertGameStates(db, chat, {
      state: JSON.stringify(snapshot([entity("hero", 5, 5,),],),),
      location_id: "loc-b",
    },);

    const fresh = await app.handle(new Request(url,),);
    expect(fresh.status,).toBe(200,);
    const freshBody = (await fresh.json()) as { data: { state: GameState } };
    expect(freshBody.data.state.entities,).toEqual([entity("hero", 5, 5,),],);
  });

  it("GET /chats/:id/game-state does not serve a legacy NULL-location row after location is known", async () => {
    const chat = await insertChats(db, `chat-loc-null-${crypto.randomUUID()}`, userId, {
      current_location_id: "loc-a",
    },);

    await insertGameStates(db, chat, {
      state: JSON.stringify(snapshot([entity("hero", 2, 2,),],),),
    },);

    const app = createApp(db, userId,);
    const url = `http://localhost/api/chats/${chat}/game-state`;

    const stale = await app.handle(new Request(url,),);
    expect(stale.status,).toBe(404,);

    const history = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-states`,),);
    expect(history.status,).toBe(200,);
    const historyBody = (await history.json()) as { data: unknown[] };
    expect(historyBody.data,).toHaveLength(1,);
  });

  it("GET /chats/:id/game-state returns 404 for a legacy invalid row", async () => {
    const legacyChatId = await insertChats(db, `chat-legacy-${crypto.randomUUID()}`, userId,);
    await insertGameStates(db, legacyChatId, {
      state: JSON.stringify({ grid: { width: 10, height: 10, }, entities: [{ id: "x", },], },),
    },);

    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${legacyChatId}/game-state`,),);
    expect(res.status,).toBe(404,);
  });

  it("GET /chats/:id/game-states returns 401 without userId", async () => {
    const app = createApp(db, null,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/game-states`,),);
    expect(res.status,).toBe(401,);
  });

  it("GET /chats/:id/game-states returns 404 for unknown chat", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${crypto.randomUUID()}/game-states`,),);
    expect(res.status,).toBe(404,);
  });

  it("GET /chats/:id/game-states respects limit and orders descending", async () => {
    const chat = await insertChats(db, `chat-limit-${crypto.randomUUID()}`, userId,);
    await seedStates(db, chat, 5,);

    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-states?limit=3`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: { id: string; messageId: string | null; createdAt: string }[] };
    expect(body.data,).toHaveLength(3,);
    const ids = new Set(body.data.map((row,) => row.id),);
    expect(ids.size,).toBe(3,);
    // Latest state (hero at x=4) must come first
    const latest = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-state`,),);
    const latestBody = (await latest.json()) as { data: { state: GameState } };
    expect(latestBody.data.state.entities,).toEqual([entity("hero", 4, 4,),],);
  });

  it("GET /chats/:id/game-states defaults to limit 20", async () => {
    const chat = await insertChats(db, `chat-default-${crypto.randomUUID()}`, userId,);
    await seedStates(db, chat, 22,);

    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-states`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: unknown[] };
    expect(body.data,).toHaveLength(20,);
  });

  it("GET /chats/:id/game-states clamps limit=0 to 1 and accepts over-max", async () => {
    const chat = await insertChats(db, `chat-clamp-${crypto.randomUUID()}`, userId,);
    await seedStates(db, chat, 3,);

    const app = createApp(db, userId,);
    const low = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-states?limit=0`,),);
    expect(low.status,).toBe(200,);
    const lowBody = (await low.json()) as { data: unknown[] };
    expect(lowBody.data,).toHaveLength(1,);

    const high = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-states?limit=500`,),);
    expect(high.status,).toBe(200,);
    const highBody = (await high.json()) as { data: unknown[] };
    expect(highBody.data,).toHaveLength(3,);
  });

  it("GET game-state routes honor explicit spoilerFree branch scoping", async () => {
    const chat = await insertChats(db, `chat-spoiler-${crypto.randomUUID()}`, userId,);
    const actorId = await insertActors(db, "GS Spoiler Actor", {},);
    const base = { status: MessageStatus.Confirmed, visibility: MessageVisibility.Visible, };
    const m1 = await insertMessages(db, chat, actorId, MessageRole.User, "one", {
      ...base,
      id: `m1-${crypto.randomUUID()}`,
    },);

    const m2 = await insertMessages(db, chat, actorId, MessageRole.Assistant, "two", {
      ...base,
      id: `m2-${crypto.randomUUID()}`,
      parent_id: m1,
    },);

    const mFuture = await insertMessages(db, chat, actorId, MessageRole.User, "future", {
      ...base,
      id: `m3-${crypto.randomUUID()}`,
      parent_id: m2,
    },);

    const branchA = `branch-a-${crypto.randomUUID()}`;
    const branchB = `branch-b-${crypto.randomUUID()}`;
    await db
      .insertInto("chat_branches",)
      .values([
        { id: branchA, chat_id: chat, parent_message_id: m2, name: "Main", is_active: 1, },
        { id: branchB, chat_id: chat, parent_message_id: mFuture, name: "Alt", is_active: 0, },
      ],)
      .execute();

    await db.updateTable("chats",).set({ active_branch_id: branchA, },).where("id", "=", chat,).execute();
    await insertGameStates(db, chat, {
      id: `gs-a-${crypto.randomUUID()}`,
      message_id: m1,
      branch_id: branchA,
      state: JSON.stringify(snapshot([entity("hero", 1, 1,),],),),
      created_at: "2026-01-01T00:00:01Z",
    },);

    await insertGameStates(db, chat, {
      id: `gs-future-${crypto.randomUUID()}`,
      message_id: mFuture,
      branch_id: branchA,
      state: JSON.stringify(snapshot([entity("hero", 2, 2,),],),),
      created_at: "2026-01-01T00:00:02Z",
    },);

    await insertGameStates(db, chat, {
      id: `gs-other-${crypto.randomUUID()}`,
      message_id: mFuture,
      branch_id: branchB,
      state: JSON.stringify(snapshot([entity("hero", 3, 3,),],),),
      created_at: "2026-01-01T00:00:03Z",
    },);

    const app = createApp(db, userId,);
    const offLatest = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-state`,),);
    const offBody = (await offLatest.json()) as { data: { state: GameState } };
    expect(offBody.data.state.entities,).toEqual([entity("hero", 3, 3,),],);

    const onLatest = await app.handle(
      new Request(`http://localhost/api/chats/${chat}/game-state?spoilerFree=true`,),
    );

    expect(onLatest.status,).toBe(200,);
    const onBody = (await onLatest.json()) as { data: { state: GameState } };
    expect(onBody.data.state.entities,).toEqual([entity("hero", 1, 1,),],);

    const offHistory = await app.handle(new Request(`http://localhost/api/chats/${chat}/game-states`,),);
    expect(((await offHistory.json()) as { data: unknown[] }).data,).toHaveLength(3,);
    const onHistory = await app.handle(
      new Request(`http://localhost/api/chats/${chat}/game-states?spoilerFree=true`,),
    );

    expect(onHistory.status,).toBe(200,);
    expect(((await onHistory.json()) as { data: unknown[] }).data,).toHaveLength(1,);

    const invalid = await app.handle(
      new Request(`http://localhost/api/chats/${chat}/game-state?spoilerFree=1`,),
    );

    expect(invalid.status,).toBe(422,);
  });
});
