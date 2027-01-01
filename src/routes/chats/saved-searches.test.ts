// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for per-user saved searches (TASK-saved-searches-per-user-chat-flag).
 *
 * Driven through the real v1 barrel (`/api/v1/chats/saved-searches`, what the
 * frontend hits): ownership scoping (list/update/delete never cross users),
 * the optional chat scope flag, and the stored filter snapshot.
 *
 * Resource contract: one private in-memory SQLite DB per describe block, no
 * ports, no cross-test ordering.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { AsyncStore, } from "../../async/store";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { v1Routes, } from "../v1";
import { savedSearchRoutes, } from "./saved-searches";

interface SavedSearchDto {
  id: string;
  name: string;
  query: string;
  chatId: string | null;
  filters: unknown;
  createdAt: string;
  updatedAt: string;
}

interface SavedSearchList {
  data: SavedSearchDto[];
}

const USER_A = "ss-user-a";
const USER_B = "ss-user-b";

/** @returns a session store stub — the barrel only stores async job state. */
function stubAsyncStore(): AsyncStore {
  return {
    track() {},
    progress() {},
    complete() {},
    fail() {},
    config: { maxInlineBytes: 65536, defaultTtlMs: 24 * 60 * 60 * 1000, queueLimit: 10_000, },
    async flush() {},
    async read() {
      return null;
    },
    destroy() {},
  };
}

/** Handler options the chats plugins read; only `database` is exercised here. */
function handlerOpts(db: Kysely<DB>,) {
  return { database: db, config: {} as never, asyncStore: stubAsyncStore(), };
}

/**
 * @param plugin route plugin to mount
 * @param userId session identity (null = no derive — exercises the 401 gate)
 */
function createApp(plugin: Elysia, userId: string | null,): Elysia {
  const app = new Elysia({ name: `test-saved-searches-${userId ?? "anon"}`, },);
  if (userId !== null) {
    const t = (k: string,) => k;
    app.derive(() => ({ userId, userRole: "user", sessionId: null, locale: "en", t, }));
  }

  return app.use(plugin,) as unknown as Elysia;
}

/**
 * @param db
 * @param userId session identity (null = no derive)
 */
function createV1App(db: Kysely<DB>, userId: string | null,): Elysia {
  return createApp(v1Routes(handlerOpts(db,),) as unknown as Elysia, userId,);
}

type Init = RequestInit;

function jsonInit(method: string, body: unknown,): Init {
  return { method, headers: { "Content-Type": "application/json", }, body: JSON.stringify(body,), };
}

async function list(db: Kysely<DB>, userId: string | null, chatId?: string,): Promise<Response> {
  const suffix = chatId === undefined ? "" : `?chatId=${encodeURIComponent(chatId,)}`;
  return createV1App(db, userId,).handle(
    new Request(`http://localhost/api/v1/chats/saved-searches${suffix}`,),
  );
}

async function create(db: Kysely<DB>, userId: string | null, body: unknown,): Promise<Response> {
  return createV1App(db, userId,).handle(
    new Request("http://localhost/api/v1/chats/saved-searches", jsonInit("POST", body,),),
  );
}

async function update(db: Kysely<DB>, userId: string | null, id: string, body: unknown,): Promise<Response> {
  return createV1App(db, userId,).handle(
    new Request(`http://localhost/api/v1/chats/saved-searches/${id}`, jsonInit("PUT", body,),),
  );
}

async function remove(db: Kysely<DB>, userId: string | null, id: string,): Promise<Response> {
  return createV1App(db, userId,).handle(
    new Request(`http://localhost/api/v1/chats/saved-searches/${id}`, { method: "DELETE", },),
  );
}

async function created(db: Kysely<DB>, userId: string, body: unknown,): Promise<SavedSearchDto> {
  const res = await create(db, userId, body,);
  if (res.status !== 200) { throw new Error(`POST saved-searches answered ${res.status}`,); }
  return (await res.json() as { data: SavedSearchDto }).data;
}

async function listed(db: Kysely<DB>, userId: string, chatId?: string,): Promise<SavedSearchDto[]> {
  const res = await list(db, userId, chatId,);
  if (res.status !== 200) { throw new Error(`GET saved-searches answered ${res.status}`,); }
  return (await res.json() as SavedSearchList).data;
}

describe("saved searches", () => {
  let db: Kysely<DB>;
  let chatA: string;
  let chatB: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    for (const id of [USER_A, USER_B,]) {
      await insertUsers(db, id, id, { id: id as never, },);
      await insertActors(db, id, { id: id as never, user_id: id as never, owner_id: id as never, },);
    }

    chatA = crypto.randomUUID();
    chatB = crypto.randomUUID();
    await insertChats(db, "Chat A", USER_A, { id: chatA as never, },);
    await insertChats(db, "Chat B", USER_B, { id: chatB as never, },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("unauthenticated list is a 401", async () => {
    expect((await list(db, null,)).status,).toBe(401,);
  });

  test("list returns only the caller's searches", async () => {
    const mine = await created(db, USER_A, { name: "A only", query: "dragon", },);
    const theirs = await created(db, USER_B, { name: "B only", query: "castle", },);

    const aList = await listed(db, USER_A,);
    expect(aList.map((s,) => s.id),).toContain(mine.id,);
    expect(aList.map((s,) => s.id),).not.toContain(theirs.id,);

    const bList = await listed(db, USER_B,);
    expect(bList.map((s,) => s.id),).toContain(theirs.id,);
    expect(bList.map((s,) => s.id),).not.toContain(mine.id,);
  });

  test("the filter snapshot round-trips", async () => {
    const filters = {
      type: "group" as const,
      status: "active" as const,
      sort: "name" as const,
      world: null,
      minMessages: 5,
      maxMessages: null,
      updatedSince: null,
    };

    const saved = await created(db, USER_A, { name: "Filtered", query: "tavern", filters, },);

    expect(saved.chatId,).toBeNull();
    expect(saved.filters,).toEqual(filters,);
  });

  test("chat-scoped listing keeps globals plus the requested chat's", async () => {
    const global = await created(db, USER_A, { name: "Global in scope test", query: "x", },);
    const scoped = await created(db, USER_A, {
      name: "Scoped to A",
      query: "y",
      chatId: chatA,
    },);

    const inA = (await listed(db, USER_A, chatA,)).map((s,) => s.id);
    expect(inA,).toContain(global.id,);
    expect(inA,).toContain(scoped.id,);

    const inB = (await listed(db, USER_A, chatB,)).map((s,) => s.id);
    expect(inB,).toContain(global.id,);
    expect(inB,).not.toContain(scoped.id,);
  });

  test("cannot scope a search to a chat the caller cannot access", async () => {
    expect((await create(db, USER_A, { name: "Foreign", query: "z", chatId: chatB, },)).status,).toBe(404,);
  });

  test("savedSearchRoutes mounts directly under the v1 prefix", async () => {
    const app = createApp(savedSearchRoutes(handlerOpts(db,), "/api/v1",), USER_A,);
    const res = await app.handle(new Request("http://localhost/api/v1/chats/saved-searches",),);
    expect(res.status,).toBe(200,);
  });

  test("cannot re-scope an owned search to a chat the caller cannot access", async () => {
    const saved = await created(db, USER_A, { name: "Rescope", query: "r", },);

    const res = await update(db, USER_A, saved.id, { name: "Rescope", query: "r", chatId: chatB, },);
    expect(res.status,).toBe(404,);

    const kept = (await listed(db, USER_A,)).find((s,) => s.id === saved.id);
    expect(kept?.chatId,).toBeNull();
  });

  test("update is scoped to the owner", async () => {
    const saved = await created(db, USER_A, { name: "Editable", query: "q", },);

    const foreign = await update(db, USER_B, saved.id, { name: "Hijacked", query: "q", },);
    expect(foreign.status,).toBe(404,);

    const own = await update(db, USER_A, saved.id, { name: "Renamed", query: "q2", chatId: chatA, },);
    expect(own.status,).toBe(200,);
    const body = await own.json() as { data: SavedSearchDto };
    expect(body.data.name,).toBe("Renamed",);
    expect(body.data.query,).toBe("q2",);
    expect(body.data.chatId,).toBe(chatA,);
  });

  test("delete is scoped to the owner", async () => {
    const saved = await created(db, USER_A, { name: "Deletable", query: "q", },);

    expect((await remove(db, USER_B, saved.id,)).status,).toBe(404,);
    expect((await remove(db, USER_A, saved.id,)).status,).toBe(200,);
    expect((await listed(db, USER_A,)).map((s,) => s.id),).not.toContain(saved.id,);
  });
});
