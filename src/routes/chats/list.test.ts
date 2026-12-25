// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression test for the chat-list scoping predicate (B11).
 *
 * `GET /chats` is served by `src/routes/chats/list.ts` and previously filtered
 * `chats.created_by` only, so a chat you were INVITED to was reachable from
 * htmx (`visibleChatsTo` in src/routes/views/access.ts) but missing from the
 * JSON list the egui frontend calls — the list silently under-reports.
 *
 * Driven through the real v1 barrel (`/api/v1/chats`, the URL
 * `api::chats_list_url` builds) rather than the unversioned handler, so the
 * mount the frontend actually hits is the one under test.
 *
 * Resource contract: one private in-memory SQLite DB (`createTestDb()` returns
 * a fresh `:memory:` handle per call). No ports, no temp paths, no ordering
 * dependence between tests.
 *
 * A second describe block covers the TASK-chat-room-filters server-side
 * filter params (type / archived / world / min-maxMessages / updatedSince /
 * sort / AND composition) on the same route, in its own DB.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { AsyncStore, } from "../../async/store";
import { ChatType, MessageRole, } from "../../db/enums";
import { WorldVisibility, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
  insertWorldMembers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { v1Routes, } from "../v1";

interface Paginated {
  data: { id: string; name?: string }[];
  pagination: { total: number; page: number; pageSize: number; totalPages: number };
}

const VIEWER = "viewer-b11";
const STRANGER = "stranger-b11";

const OWN_CHAT = "chat-b11-own";
const JOINED_CHAT = "chat-b11-joined";
const FOREIGN_CHAT = "chat-b11-foreign";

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

/**
 * @param db
 * @param userId session identity the request runs as
 */
function createV1App(db: Kysely<DB>, userId: string,): Elysia {
  const t = (k: string,) => k;
  return new Elysia({ name: "test-chats-list-scoping", },)
    .derive(() => ({ userId, userRole: "user", sessionId: null, locale: "en", t, }))
    .use(v1Routes({ database: db, config: {} as never, asyncStore: stubAsyncStore(), },),) as unknown as Elysia;
}

/**
 * @param db
 * @param userId session identity the request runs as
 * @param query string appended after `/api/v1/chats`
 * @throws {Error} when the route answers non-200
 * @returns the paginated body the frontend receives
 */
async function listChats(db: Kysely<DB>, userId: string, query = "",): Promise<Paginated> {
  const res = await createV1App(db, userId,)
    .handle(new Request(`http://localhost/api/v1/chats${query}`,),);

  if (res.status !== 200) {
    throw new Error(`GET /api/v1/chats${query} answered ${res.status}`,);
  }

  return await res.json() as Paginated;
}

describe("GET /api/v1/chats — viewer scoping", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    for (const id of [VIEWER, STRANGER,]) {
      await insertUsers(db, id, id, { id: id as never, },);
      await insertActors(db, id, { id: id as never, user_id: id as never, owner_id: id as never, },);
    }

    await insertChats(db, "Own", VIEWER, { id: OWN_CHAT as never, },);
    await insertChatParticipants(db, OWN_CHAT, VIEWER,);

    await insertChats(db, "Joined", STRANGER, { id: JOINED_CHAT as never, },);
    await insertChatParticipants(db, JOINED_CHAT, VIEWER,);
    await insertChatParticipants(db, JOINED_CHAT, STRANGER,);

    await insertChats(db, "Foreign", STRANGER, { id: FOREIGN_CHAT as never, },);
    await insertChatParticipants(db, FOREIGN_CHAT, STRANGER,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("a chat the viewer created is listed", async () => {
    const ids = (await listChats(db, VIEWER,)).data.map((c,) => c.id);
    expect(ids,).toContain(OWN_CHAT,);
  });

  test("a chat the viewer was added to as a participant is listed", async () => {
    const ids = (await listChats(db, VIEWER,)).data.map((c,) => c.id);
    expect(ids,).toContain(JOINED_CHAT,);
  });

  test("a chat the viewer has no relationship to is not listed", async () => {
    const ids = (await listChats(db, VIEWER,)).data.map((c,) => c.id);
    expect(ids,).not.toContain(FOREIGN_CHAT,);
    expect([...ids,].sort(),).toEqual([JOINED_CHAT, OWN_CHAT,].sort(),);
  });

  test("the stranger sees only the chats they created or joined", async () => {
    const ids = (await listChats(db, STRANGER,)).data.map((c,) => c.id);
    expect([...ids,].sort(),).toEqual([FOREIGN_CHAT, JOINED_CHAT,].sort(),);
  });

  test("the count query agrees with the list query", async () => {
    const full = await listChats(db, VIEWER,);
    expect(full.pagination.total,).toBe(full.data.length,);
    expect(full.pagination.total,).toBe(2,);

    // Paging must not change `total`: it comes from the same predicate, so a
    // page of 1 still reports both visible chats rather than the page length.
    const paged = await listChats(db, VIEWER, "?page=1&pageSize=1",);
    expect(paged.data.length,).toBe(1,);
    expect(paged.pagination.total,).toBe(full.pagination.total,);
    expect(paged.pagination.total,).toBe(2,);
  });
});

// ── Filter dimensions (TASK-chat-room-filters) ────────────
//
// GET /api/v1/chats accepts optional AND-composed filter params. These tests
// pin each dimension plus one composition case, so the client-side filter bar
// (chat-filters.ts -> _filterParams()) can rely on the server contract.

const F_USER = "filter-user";

const F_DIRECT = "chat-filter-direct";
const F_GROUP_W1 = "chat-filter-group-w1";
const F_GROUP_W2 = "chat-filter-group-w2";
const F_ARCHIVED = "chat-filter-archived";
const F_NOISY = "chat-filter-noisy";
const F_QUIET = "chat-filter-quiet";
const F_STALE = "chat-filter-stale";

const OLD_ISO = "2026-01-01T00:00:00.000Z";
const RECENT_ISO = "2026-06-01T00:00:00.000Z";

describe("GET /api/v1/chats — filter dimensions", () => {
  let db: Kysely<DB>;
  let world1: string;
  let world2: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    await insertUsers(db, F_USER, F_USER, { id: F_USER as never, },);
    await insertActors(db, F_USER, { id: F_USER as never, user_id: F_USER as never, owner_id: F_USER as never, },);

    world1 = await insertWorlds(db, F_USER, "Filter World One",);
    world2 = await insertWorlds(db, F_USER, "Filter World Two",);

    await insertChats(db, "Direct", F_USER, { id: F_DIRECT as never, type: ChatType.Direct, },);
    await insertChats(db, "Group W1", F_USER, { id: F_GROUP_W1 as never, type: ChatType.Group, world_id: world1, },);
    await insertChats(db, "Group W2", F_USER, { id: F_GROUP_W2 as never, type: ChatType.Group, world_id: world2, },);
    await insertChats(db, "Archived", F_USER, {
      id: F_ARCHIVED as never,
      type: ChatType.Direct,
      is_pinned: "archived",
    },);

    await insertChats(db, "Noisy", F_USER, { id: F_NOISY as never, },);
    await insertChats(db, "Quiet", F_USER, { id: F_QUIET as never, },);
    await insertChats(db, "Stale", F_USER, { id: F_STALE as never, updated_at: OLD_ISO, },);

    for (let i = 0; i < 15; i++) {
      await insertMessages(db, F_NOISY, F_USER, MessageRole.User, `noisy ${i}`,);
    }

    for (let i = 0; i < 2; i++) {
      await insertMessages(db, F_QUIET, F_USER, MessageRole.User, `quiet ${i}`,);
    }
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("type=group narrows to group chats", async () => {
    const res = await listChats(db, F_USER, `?type=${ChatType.Group}`,);
    expect([...res.data,].map((c,) => c.id).sort(),).toEqual([F_GROUP_W1, F_GROUP_W2,].sort(),);
    expect(res.pagination.total,).toBe(2,);
  });

  test("archived=true returns only archived chats", async () => {
    const res = await listChats(db, F_USER, "?archived=true",);
    expect(res.data.map((c,) => c.id),).toEqual([F_ARCHIVED,],);
  });

  test("archived=false excludes archived chats", async () => {
    const res = await listChats(db, F_USER, "?archived=false",);
    const ids = res.data.map((c,) => c.id);
    expect(ids,).not.toContain(F_ARCHIVED,);
    expect(ids,).toContain(F_DIRECT,);
  });

  test("world narrows to chats linked to that world", async () => {
    const res = await listChats(db, F_USER, `?world=${world1}`,);
    expect(res.data.map((c,) => c.id),).toEqual([F_GROUP_W1,],);
  });

  test("minMessages excludes chats below the visible-message floor", async () => {
    const res = await listChats(db, F_USER, "?minMessages=10",);
    expect(res.data.map((c,) => c.id),).toEqual([F_NOISY,],);
  });

  test("maxMessages caps the visible-message count", async () => {
    const res = await listChats(db, F_USER, "?maxMessages=5",);
    const ids = res.data.map((c,) => c.id);
    expect(ids,).toContain(F_QUIET,);
    expect(ids,).not.toContain(F_NOISY,);
  });

  test("updatedSince excludes chats untouched before the cutoff", async () => {
    const res = await listChats(db, F_USER, `?updatedSince=${encodeURIComponent(RECENT_ISO,)}`,);
    const ids = res.data.map((c,) => c.id);
    expect(ids,).not.toContain(F_STALE,);
    expect(ids,).toContain(F_DIRECT,);
  });

  test("filters compose with AND logic", async () => {
    const res = await listChats(db, F_USER, `?type=${ChatType.Group}&world=${world2}`,);
    expect(res.data.map((c,) => c.id),).toEqual([F_GROUP_W2,],);
  });

  test("sort=name orders alphabetically", async () => {
    const res = await listChats(db, F_USER, `?type=${ChatType.Group}&sort=name`,);
    expect(res.data.map((c,) => c.name),).toEqual(["Group W1", "Group W2",],);
  });

  test("filter pagination reports the filtered total, not the page size", async () => {
    const paged = await listChats(db, F_USER, `?type=${ChatType.Group}&pageSize=1`,);
    expect(paged.data.length,).toBe(1,);
    expect(paged.pagination.total,).toBe(2,);
  });
});

describe("GET /api/v1/chats — public chats in private worlds", () => {
  const outsider = "world-gate-outsider";
  const worldOwner = "world-gate-owner";
  const member = "world-gate-member";
  const third = "world-gate-third";
  const privateWorld = "world-gate-private";
  const publicWorld = "world-gate-public";
  const hidden = "world-gate-hidden-chat";
  const shownWorld = "world-gate-public-world-chat";
  const shownWorldless = "world-gate-worldless-chat";
  const privateChat = "world-gate-private-chat";

  let db: Kysely<DB>;

  async function listAs(userId: string | null, userRole: string,): Promise<Paginated> {
    const app = new Elysia({ name: "test-chats-list-world-gate", },)
      .derive(() => ({ userId, userRole, sessionId: null, locale: "en", t: (k: string,) => k, }))
      .use(v1Routes({ database: db, config: {} as never, asyncStore: stubAsyncStore(), },),) as unknown as Elysia;

    const res = await app.handle(new Request("http://localhost/api/v1/chats",),);
    expect(res.status,).toBe(200,);
    return await res.json() as Paginated;
  }

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    for (const id of [outsider, worldOwner, member, third,]) {
      await insertUsers(db, id, id, { id: id as never, },);
      await insertActors(db, id, { id: id as never, user_id: id as never, owner_id: id as never, },);
    }

    await insertWorlds(db, worldOwner, "Private", { id: privateWorld as never, visibility: WorldVisibility.Private, },);
    await insertWorlds(db, worldOwner, "Public", { id: publicWorld as never, visibility: WorldVisibility.Public, },);
    await insertWorldMembers(db, privateWorld, member,);

    await insertChats(db, "Hidden In Private", third, {
      id: hidden as never,
      visibility: "public",
      world_id: privateWorld as never,
    },);

    await insertChats(db, "Shown In Public World", third, {
      id: shownWorld as never,
      visibility: "public",
      world_id: publicWorld as never,
    },);

    await insertChats(db, "Shown Worldless", third, {
      id: shownWorldless as never,
      visibility: "public",
    },);

    await insertChats(db, "Private In Private", third, {
      id: privateChat as never,
      visibility: "private",
      world_id: privateWorld as never,
    },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("an outsider receives no row or fields for a public chat in a private world", async () => {
    const body = await listAs(outsider, "user",);
    const ids = body.data.map((c,) => c.id);
    expect(ids,).not.toContain(hidden,);
    expect(ids,).not.toContain(privateChat,);
    expect(ids,).toContain(shownWorld,);
    expect(ids,).toContain(shownWorldless,);
    expect(body.data.some((c,) => c.name === "Hidden In Private"),).toBe(false,);
    expect(JSON.stringify(body,),).not.toContain(hidden,);
    expect(body.pagination.total,).toBe(body.data.length,);
  });

  test("the world owner and a world member see the private-world public chat", async () => {
    for (const viewer of [worldOwner, member,]) {
      const ids = (await listAs(viewer, "user",)).data.map((c,) => c.id);
      expect(ids,).toContain(hidden,);
    }
  });

  test("an admin sees public chats in every world", async () => {
    const ids = (await listAs(outsider, "admin",)).data.map((c,) => c.id);
    expect(ids,).toContain(hidden,);
  });

  test("guest listing stays limited to public worlds and worldless public chats", async () => {
    const ids = (await listAs(null, "guest",)).data.map((c,) => c.id);
    expect(ids,).toContain(shownWorld,);
    expect(ids,).toContain(shownWorldless,);
    expect(ids,).not.toContain(hidden,);
    expect(ids,).not.toContain(privateChat,);
  });
});

// ── SQL pagination / sort semantics (next-wave-1221u-A) ────
//
// Pins the ORDER BY + LIMIT/OFFSET contract now executed in SQL: every
// sort's primary key, its updated_at DESC tie-break, the final id ASC
// tie-break, page boundaries, and filter combos against the total.

const P_USER = "page-user";
const PA = "chat-page-a";
const PB = "chat-page-b";
const PC = "chat-page-c";
const PD = "chat-page-d";
const PE = "chat-page-e";
const PF = "chat-page-f";
const PG_LO = "chat-page-g-low";
const PG_HI = "chat-page-g-high";

describe("GET /api/v1/chats — SQL sort and pagination", () => {
  let db: Kysely<DB>;

  async function listQuery(userId: string | null, userRole: string, query = "",): Promise<Paginated> {
    const app = new Elysia({ name: "test-chats-list-sql-page", },)
      .derive(() => ({ userId, userRole, sessionId: null, locale: "en", t: (k: string,) => k, }))
      .use(v1Routes({ database: db, config: {} as never, asyncStore: stubAsyncStore(), },),) as unknown as Elysia;

    const res = await app.handle(new Request(`http://localhost/api/v1/chats${query}`,),);
    expect(res.status,).toBe(200,);
    return await res.json() as Paginated;
  }

  const ids = (r: Paginated,): string[] => r.data.map((c,) => c.id);

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, P_USER, P_USER, { id: P_USER as never, },);
    await insertActors(db, P_USER, { id: P_USER as never, user_id: P_USER as never, owner_id: P_USER as never, },);

    // Deliberately shuffled insert order: ordering must come from SQL.
    await insertChats(db, "Zulu", P_USER, {
      id: PD as never,
      updated_at: "2026-06-04T00:00:00.000Z",
      visible_message_count: 9,
    },);

    await insertChats(db, "Same", P_USER, {
      id: PF as never,
      updated_at: "2026-05-01T00:00:00.000Z",
      visible_message_count: 0,
    },);

    await insertChats(db, "Alpha", P_USER, {
      id: PC as never,
      is_pinned: "pinned",
      updated_at: "2026-06-02T00:00:00.000Z",
      visible_message_count: 1,
    },);

    await insertChats(db, "Mid", P_USER, {
      id: PE as never,
      is_pinned: "archived",
      updated_at: "2026-06-01T00:00:00.000Z",
      visible_message_count: 5,
    },);

    await insertChats(db, "Same", P_USER, {
      id: PB as never,
      is_pinned: "pinned",
      updated_at: "2026-06-03T00:00:00.000Z",
      visible_message_count: 5,
    },);

    await insertChats(db, "Same", P_USER, {
      id: PA as never,
      is_pinned: "pinned",
      updated_at: "2026-06-03T00:00:00.000Z",
      visible_message_count: 5,
    },);

    await insertChatParticipants(db, PA, P_USER, { unread_count: 3, },);
    await insertChatParticipants(db, PB, P_USER, { unread_count: 3, },);
    await insertChatParticipants(db, PC, P_USER, { unread_count: 10, },);
    await insertChatParticipants(db, PE, P_USER, { unread_count: 3, },);

    await insertChats(db, "Guest Low", P_USER, {
      id: PG_LO as never,
      visibility: "public",
      updated_at: "2026-06-10T00:00:00.000Z",
      visible_message_count: 2,
    },);

    await insertChats(db, "Guest High", P_USER, {
      id: PG_HI as never,
      visibility: "public",
      updated_at: "2026-06-09T00:00:00.000Z",
      visible_message_count: 7,
    },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("default sort is updated_at DESC with id ASC breaking ties", async () => {
    const res = await listQuery(P_USER, "user", "?archived=false&minMessages=0",);
    // PA/PB share name+updated_at; PG_* are newer, so scope to the six
    // private fixture chats via the archived=false + count window below.
    const scoped = ids(res,).filter((id,) => [PA, PB, PC, PD, PF,].includes(id,));
    expect(scoped,).toEqual([PD, PA, PB, PC, PF,],);
    expect(res.pagination.total,).toBe(7,);
  });

  test("sort=name orders by name, then updated_at DESC, then id ASC", async () => {
    const res = await listQuery(P_USER, "user", "?sort=name&minMessages=0&maxMessages=9",);
    expect(ids(res,),).toEqual([PC, PG_HI, PG_LO, PE, PA, PB, PF, PD,],);
  });

  test("sort=pinned-first puts pinned chats first, newest first within groups", async () => {
    const res = await listQuery(P_USER, "user", "?sort=pinned-first&minMessages=0&maxMessages=9",);
    expect(ids(res,),).toEqual([PA, PB, PC, PG_LO, PG_HI, PD, PE, PF,],);
  });

  test("sort=unread uses the viewer's unread_count, missing participant counts as 0", async () => {
    const res = await listQuery(P_USER, "user", "?sort=unread&minMessages=0&maxMessages=9",);
    expect(ids(res,),).toEqual([PC, PA, PB, PE, PG_LO, PG_HI, PD, PF,],);
  });

  test("guest sort=unread orders by visible_message_count DESC", async () => {
    const res = await listQuery(null, "guest", "?sort=unread",);
    const guestIds = ids(res,);
    expect(guestIds.indexOf(PG_HI,),).toBeGreaterThanOrEqual(0,);
    expect(guestIds.indexOf(PG_HI,),).toBeLessThan(guestIds.indexOf(PG_LO,),);
  });

  test("pages slice the SQL-ordered rows; total stays the filtered count", async () => {
    const q = "?archived=false&minMessages=5&pageSize=2";
    const p1 = await listQuery(P_USER, "user", `${q}&page=1`,);
    const p2 = await listQuery(P_USER, "user", `${q}&page=2`,);
    const p3 = await listQuery(P_USER, "user", `${q}&page=3`,);
    const p4 = await listQuery(P_USER, "user", `${q}&page=4`,);
    expect([...ids(p1,), ...ids(p2,), ...ids(p3,),],).toEqual([PG_HI, PD, PA, PB,],);
    expect(ids(p1,),).toEqual([PG_HI, PD,],);
    expect(ids(p2,),).toEqual([PA, PB,],);
    expect(ids(p3,),).toEqual([],);
    expect(ids(p4,),).toEqual([],);
    for (const p of [p1, p2, p3, p4,]) {
      expect(p.pagination.total,).toBe(4,);
      expect(p.pagination.pageSize,).toBe(2,);
    }
  });

  test("defaults: page 1 at pageSize 50; pageSize 200 (the cap) is accepted", async () => {
    const res = await listQuery(P_USER, "user",);
    expect(res.pagination.page,).toBe(1,);
    expect(res.pagination.pageSize,).toBe(50,);
    const capped = await listQuery(P_USER, "user", "?pageSize=200",);
    expect(capped.pagination.pageSize,).toBe(200,);
    expect(capped.data.length,).toBe(capped.pagination.total,);
  });

  test("filter combos compose in SQL and an empty result reports total 0", async () => {
    const combo = await listQuery(P_USER, "user", "?archived=false&minMessages=5&maxMessages=5&sort=name",);
    expect(ids(combo,),).toEqual([PA, PB,],);
    expect(combo.pagination.total,).toBe(2,);

    const empty = await listQuery(P_USER, "user", "?minMessages=99",);
    expect(empty.data,).toEqual([],);
    expect(empty.pagination.total,).toBe(0,);
  });
});
