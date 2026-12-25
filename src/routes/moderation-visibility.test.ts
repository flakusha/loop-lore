// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests: a live ban/block hides chats from its target on every
 * chat surface — activity, the world chat list, the htmx view lists and the
 * JSON chat list.
 *
 * A `global` row hides every chat whatever `scope_id` carries; a `chat` row
 * hides only the chat whose id equals its `scope_id`.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import { ChatVisibility, } from "../db/enums";
import { WorldVisibility, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertModerationActions,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { computeActivity, } from "./activity";
import { listRoutes, } from "./chats/list";
import { visibleChatsTo, } from "./views/access";
import { loadChatsListViewModel, } from "./views/chats";
import { chatsRoutes, } from "./worlds/chats";

const mockConfig = {} as Config;

describe("moderation visibility across chat surfaces", () => {
  let db: Kysely<DB>;
  const ownerId = crypto.randomUUID();
  const viewerId = crypto.randomUUID();
  const worldId = crypto.randomUUID();
  const blockedChatId = crypto.randomUUID();
  const otherChatId = crypto.randomUUID();

  beforeEach(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertUsers(db, "viewer", "Viewer", { id: viewerId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(db, "Viewer", { id: viewerId, user_id: viewerId, owner_id: viewerId, } as never,);
    await insertWorlds(db, viewerId, "World", { id: worldId, visibility: WorldVisibility.Public, } as never,);
    await insertChats(db, "Blocked Chat", ownerId, {
      id: blockedChatId,
      world_id: worldId,
      visibility: ChatVisibility.Public,
    } as never,);

    await insertChats(db, "Other Chat", ownerId, {
      id: otherChatId,
      world_id: worldId,
      visibility: ChatVisibility.Public,
    } as never,);

    await insertChatParticipants(db, blockedChatId, viewerId, { role_in_chat: "member", },);
    await insertChatParticipants(db, otherChatId, viewerId, { role_in_chat: "member", },);
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  test("activity: a global ban hides every chat even when it carries a scope_id", async () => {
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "global", { scope_id: blockedChatId, },);

    expect(await computeActivity(db, viewerId,),).toEqual({},);
  });

  test("activity: a chat-scoped block hides only that chat", async () => {
    await insertModerationActions(db, "block", viewerId, ownerId, "spam", "chat", { scope_id: blockedChatId, },);

    expect(Object.keys(await computeActivity(db, viewerId,),),).toEqual([otherChatId,],);
  });

  test("world chat list: hides the blocked chat, keeps the unrelated one", async () => {
    await insertModerationActions(db, "block", viewerId, ownerId, "spam", "chat", { scope_id: blockedChatId, },);

    const app = new Elysia({ name: "test-mod-world-chats", },)
      .derive(() => ({ userId: viewerId, userRole: "user", }))
      .use(chatsRoutes({ database: db, config: mockConfig, } as never,),);

    const res = await app.handle(new Request(`http://localhost/api/worlds/${worldId}/chats`,),);
    const body = await res.text();

    expect(res.status,).toBe(200,);
    expect(body,).toContain(otherChatId,);
    expect(body,).not.toContain(blockedChatId,);
  });

  test("world chat list: a global ban with a scope_id hides every chat", async () => {
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "global", { scope_id: blockedChatId, },);

    const app = new Elysia({ name: "test-mod-world-chats-global", },)
      .derive(() => ({ userId: viewerId, userRole: "user", }))
      .use(chatsRoutes({ database: db, config: mockConfig, } as never,),);

    const res = await app.handle(new Request(`http://localhost/api/worlds/${worldId}/chats`,),);
    const body = await res.text();

    expect(res.status,).toBe(200,);
    expect(body,).not.toContain(blockedChatId,);
    expect(body,).not.toContain(otherChatId,);
  });

  test("view lists: hide the banned participant chat", async () => {
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "chat", { scope_id: blockedChatId, },);

    const rows = await db
      .selectFrom("chats",)
      .select("id",)
      .where(visibleChatsTo({ userId: viewerId, userRole: "user", },),)
      .execute();

    expect(rows.map((row,) => row.id),).toEqual([otherChatId,],);

    const model = await loadChatsListViewModel({
      database: db,
      params: new URLSearchParams(),
      viewer: { userId: viewerId, isAdmin: false, },
    },);

    expect(model.chats.map((chat,) => chat.id),).toEqual([otherChatId,],);
  });

  test("chats JSON list: hides the banned participant chat", async () => {
    // The public arm of `visibleToViewer` is not moderation-scoped, so pin
    // the participant arm by making both chats non-public.
    await db.updateTable("chats",).set({ visibility: "unlisted", },).execute();
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "chat", { scope_id: blockedChatId, },);

    const app = new Elysia({ name: "test-mod-chats-list", },)
      .derive(() => ({ userId: viewerId, userRole: "user", }))
      .use(listRoutes({ database: db, config: mockConfig, },),);

    const res = await app.handle(new Request("http://localhost/api/chats",),);
    const body = await res.text();

    expect(res.status,).toBe(200,);
    expect(body,).toContain(otherChatId,);
    expect(body,).not.toContain(blockedChatId,);
  });
});
