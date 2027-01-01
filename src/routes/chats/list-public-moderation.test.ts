// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The PUBLIC arm of `visibleToViewer` (GET /api/chats) must be
 * moderation-scoped for authenticated callers: a live ban/block against the
 * viewer hides the public chat from the JSON list too. Guests (userId null)
 * stay unscoped — no moderation row targets them — and admins keep their
 * bypass.
 *
 * The viewer here is deliberately NOT a participant and NOT the creator, so
 * only the public arm can match.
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
  insertChats,
  insertModerationActions,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { listRoutes, } from "./list";

const mockConfig = {} as Config;

describe("chats JSON list: the public arm is moderation-scoped", () => {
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
    await insertWorlds(db, ownerId, "World", { id: worldId, visibility: WorldVisibility.Public, } as never,);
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
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  const list = async (userId: string | null, userRole: string | null,) => {
    const app = new Elysia({ name: `test-mod-public-arm-${userRole}`, },)
      .derive(() => ({ userId, userRole, }))
      .use(listRoutes({ database: db, config: mockConfig, },),);

    const res = await app.handle(new Request("http://localhost/api/chats",),);
    expect(res.status,).toBe(200,);
    return await res.text();
  };

  test("a chat-scoped block hides the public chat from a non-participant viewer", async () => {
    await insertModerationActions(db, "block", viewerId, ownerId, "spam", "chat", { scope_id: blockedChatId, },);

    const body = await list(viewerId, "user",);

    expect(body,).not.toContain(blockedChatId,);
    expect(body,).toContain(otherChatId,);
  });

  test("a global ban hides every public chat", async () => {
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "global", { scope_id: blockedChatId, },);

    const body = await list(viewerId, "user",);

    expect(body,).not.toContain(blockedChatId,);
    expect(body,).not.toContain(otherChatId,);
  });

  test("an un-banned viewer still sees both public chats", async () => {
    const body = await list(viewerId, "user",);

    expect(body,).toContain(blockedChatId,);
    expect(body,).toContain(otherChatId,);
  });

  test("an admin still sees the blocked public chat", async () => {
    await insertModerationActions(db, "block", viewerId, ownerId, "spam", "chat", { scope_id: blockedChatId, },);

    const body = await list(viewerId, "admin",);

    expect(body,).toContain(blockedChatId,);
  });

  test("a guest still sees public chats", async () => {
    await insertModerationActions(db, "block", viewerId, ownerId, "spam", "chat", { scope_id: blockedChatId, },);

    const body = await list(null, "guest",);

    expect(body,).toContain(blockedChatId,);
    expect(body,).toContain(otherChatId,);
  });
});
