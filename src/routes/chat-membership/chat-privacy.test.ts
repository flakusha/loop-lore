// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat visibility enforcement.
 *
 * A chat is joinable/discoverable only when it is PUBLIC and lives in a world
 * the caller can access. Private chats stay closed to everyone who is not
 * already an owner or participant.
 */

import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { ChatVisibility, } from "../../db/enums";
import { WorldVisibility, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
  insertWorldMembers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { joinRoutes, } from "./join";
import { joinableRoutes, } from "./joinable";

const mockConfig: Partial<Config> = {};

function makeApp(db: Kysely<DB>, userId: string | null,) {
  return new Elysia({ name: "test-chat-privacy", },)
    .derive(() => ({ userId, userRole: "user", }))
    .use(joinRoutes({ database: db, config: mockConfig as Config, },),)
    .use(joinableRoutes({ database: db, config: mockConfig as Config, },),);
}

interface ErrorBody {
  error: string;
  code: string;
}

interface JoinableBody {
  data: Array<{ chatId: string; worldId?: string }>;
}

describe("chat visibility — join", () => {
  test("403 when a non-participant joins a private chat in a public world", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = uid();
    const userId = uid();
    const worldId = uid();
    const chatId = uid();
    await insertUsers(db, `u-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `u-${userId}`, "User", { id: userId, } as never,);
    await insertActors(db, "Owner Actor", { id: ownerId, actor_type: "user", } as never,);
    await insertActors(db, "User Actor", { id: userId, actor_type: "user", } as never,);
    await insertWorlds(db, ownerId, "Public World", {
      id: worldId,
      visibility: WorldVisibility.Public,
    } as never,);

    await insertChats(db, "Secret Chat", ownerId, {
      id: chatId,
      type: "group",
      mode: "story",
      world_id: worldId,
      visibility: ChatVisibility.Private,
    } as never,);

    const app = makeApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/join`, { method: "POST", },),
    );

    expect(res.status,).toBe(403,);
    const body = (await res.json()) as ErrorBody;
    expect(body.error,).toMatch(/private/i,);

    const participants = await db
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(participants,).toHaveLength(0,);

    await db.destroy();
  });

  test("403 when a world member joins a private chat", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = uid();
    const memberId = uid();
    const worldId = uid();
    const chatId = uid();
    await insertUsers(db, `u-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `u-${memberId}`, "Member", { id: memberId, } as never,);
    await insertActors(db, "Owner Actor", { id: ownerId, actor_type: "user", } as never,);
    await insertActors(db, "Member Actor", { id: memberId, actor_type: "user", } as never,);
    await insertWorlds(db, ownerId, "Private World", {
      id: worldId,
      visibility: WorldVisibility.Private,
    } as never,);

    await insertWorldMembers(db, worldId, memberId,);

    await insertChats(db, "Secret Chat", ownerId, {
      id: chatId,
      type: "group",
      mode: "story",
      world_id: worldId,
      visibility: ChatVisibility.Private,
    } as never,);

    const app = makeApp(db, memberId,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/join`, { method: "POST", },),
    );

    expect(res.status,).toBe(403,);
    const body = (await res.json()) as ErrorBody;
    expect(body.error,).toMatch(/private/i,);

    await db.destroy();
  });

  test("201 when a non-participant joins a public chat in an accessible world", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = uid();
    const userId = uid();
    const worldId = uid();
    const chatId = uid();
    await insertUsers(db, `u-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `u-${userId}`, "User", { id: userId, } as never,);
    await insertActors(db, "Owner Actor", { id: ownerId, actor_type: "user", } as never,);
    await insertActors(db, "User Actor", { id: userId, actor_type: "user", } as never,);
    await insertWorlds(db, ownerId, "Public World", {
      id: worldId,
      visibility: WorldVisibility.Public,
    } as never,);

    await insertChats(db, "Open Chat", ownerId, {
      id: chatId,
      type: "group",
      mode: "story",
      world_id: worldId,
      visibility: ChatVisibility.Public,
    } as never,);

    const app = makeApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/join`, { method: "POST", },),
    );

    expect(res.status,).toBe(201,);
    const body = (await res.json()) as { chatId: string; joined: boolean };
    expect(body.chatId,).toBe(chatId,);
    expect(body.joined,).toBe(true,);

    await db.destroy();
  });

  test("403 when a non-participant joins a public chat in a world they cannot access", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = uid();
    const outsiderId = uid();
    const worldId = uid();
    const chatId = uid();
    await insertUsers(db, `u-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `u-${outsiderId}`, "Outsider", { id: outsiderId, } as never,);
    await insertActors(db, "Owner Actor", { id: ownerId, actor_type: "user", } as never,);
    await insertActors(db, "Outsider Actor", { id: outsiderId, actor_type: "user", } as never,);
    await insertWorlds(db, ownerId, "Private World", {
      id: worldId,
      visibility: WorldVisibility.Private,
    } as never,);

    await insertChats(db, "Open Chat", ownerId, {
      id: chatId,
      type: "group",
      mode: "story",
      world_id: worldId,
      visibility: ChatVisibility.Public,
    } as never,);

    const app = makeApp(db, outsiderId,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/join`, { method: "POST", },),
    );

    expect(res.status,).toBe(403,);
    const body = (await res.json()) as ErrorBody;
    expect(body.error,).toMatch(/not a member/i,);

    await db.destroy();
  });
});

describe("chat visibility — joinable listing", () => {
  test("excludes private chats and chats in inaccessible worlds", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = uid();
    const userId = uid();
    const otherActorId = uid();
    const accessibleWorldId = uid();
    const inaccessibleWorldId = uid();

    await insertUsers(db, `u-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `u-${userId}`, "User", { id: userId, } as never,);
    await insertActors(db, "Owner Actor", { id: ownerId, actor_type: "user", } as never,);
    await insertActors(db, "User Actor", { id: userId, actor_type: "user", } as never,);
    await insertActors(db, "Other Actor", { id: otherActorId, actor_type: "user", } as never,);

    await insertWorlds(db, ownerId, "Accessible World", {
      id: accessibleWorldId,
      visibility: WorldVisibility.Private,
    } as never,);

    await insertWorldMembers(db, accessibleWorldId, userId,);

    await insertWorlds(db, ownerId, "Inaccessible World", {
      id: inaccessibleWorldId,
      visibility: WorldVisibility.Private,
    } as never,);

    const publicChatId = uid();
    await insertChats(db, "Public Chat", ownerId, {
      id: publicChatId,
      type: "group",
      mode: "story",
      world_id: accessibleWorldId,
      visibility: ChatVisibility.Public,
    } as never,);

    await insertChatParticipants(db, publicChatId, otherActorId,);

    const privateChatId = uid();
    await insertChats(db, "Private Chat", ownerId, {
      id: privateChatId,
      type: "group",
      mode: "story",
      world_id: accessibleWorldId,
      visibility: ChatVisibility.Private,
    } as never,);

    await insertChatParticipants(db, privateChatId, otherActorId,);

    const foreignWorldChatId = uid();
    await insertChats(db, "Foreign Chat", ownerId, {
      id: foreignWorldChatId,
      type: "group",
      mode: "story",
      world_id: inaccessibleWorldId,
      visibility: ChatVisibility.Public,
    } as never,);

    await insertChatParticipants(db, foreignWorldChatId, otherActorId,);

    const app = makeApp(db, userId,);
    const res = await app.handle(new Request("http://localhost/api/chats/joinable",),);

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as JoinableBody;
    const ids = body.data.map((c,) => c.chatId);
    expect(ids,).toContain(publicChatId,);
    expect(ids,).not.toContain(privateChatId,);
    expect(ids,).not.toContain(foreignWorldChatId,);

    await db.destroy();
  });
});
