// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests: a live ban hides a chat from the banned user in the join
 * gate and in the joinable discovery lists.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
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
  insertModerationActions,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { joinRoutes, } from "./join";
import { joinableRoutes, } from "./joinable";

const mockConfig = {} as Config;

describe("banned user — join gate and joinable lists", () => {
  let db: Kysely<DB>;
  const ownerId = crypto.randomUUID();
  const viewerId = crypto.randomUUID();
  const worldId = crypto.randomUUID();
  const chatId = crypto.randomUUID();

  beforeEach(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertUsers(db, "viewer", "Viewer", { id: viewerId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(db, "Viewer", { id: viewerId, user_id: viewerId, owner_id: viewerId, } as never,);
    await insertWorlds(db, ownerId, "World", { id: worldId, visibility: WorldVisibility.Public, } as never,);
    await insertChats(db, "Public Chat", ownerId, {
      id: chatId,
      world_id: worldId,
      visibility: ChatVisibility.Public,
    } as never,);

    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner", },);
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  test("join is forbidden for a user banned from the chat", async () => {
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "chat", { scope_id: chatId, },);

    const app = new Elysia({ name: "test-banned-join", },)
      .derive(() => ({ userId: viewerId, userRole: "user", }))
      .use(joinRoutes({ database: db, config: mockConfig, },),);

    const res = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/join`, { method: "POST", },),
    );

    expect(res.status,).toBe(403,);
    expect(
      await db
        .selectFrom("chat_participants",)
        .select("actor_id",)
        .where("chat_id", "=", chatId,)
        .where("actor_id", "=", viewerId,)
        .executeTakeFirst(),
    ).toBeUndefined();
  });

  test("joinable list omits a chat the caller is banned from", async () => {
    const app = new Elysia({ name: "test-banned-joinable", },)
      .derive(() => ({ userId: viewerId, userRole: "user", }))
      .use(joinableRoutes({ database: db, config: mockConfig, },),);

    const before = await (await app.handle(new Request("http://localhost/api/chats/joinable",),)).text();
    expect(before,).toContain(chatId,);

    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "chat", { scope_id: chatId, },);

    const after = await (await app.handle(new Request("http://localhost/api/chats/joinable",),)).text();
    expect(after,).not.toContain(chatId,);
  });
});
