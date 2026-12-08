// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for the shared moderation-visibility predicate: the
 * block-action vocabulary, the pure row reducer, and the SQL filter against
 * a seeded database (live rows hide, revoked/expired rows hide nothing).
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertChats,
  insertModerationActions,
  insertUsers,
} from "../../test-utils/insert-helpers";
import {
  chatsWithoutModerationBlock,
  hiddenChatsByModeration,
  MODERATION_BLOCK_ACTIONS,
} from "./moderation-visibility";

describe("MODERATION_BLOCK_ACTIONS", () => {
  test("covers ban and block only", () => {
    expect([...MODERATION_BLOCK_ACTIONS,],).toEqual(["ban", "block",],);
  });
});

describe("hiddenChatsByModeration", () => {
  test("empty rows block nothing", () => {
    expect(hiddenChatsByModeration([],),).toEqual({
      globallyBlocked: false,
      blockedChatIds: new Set(),
    },);
  });

  test("a global row blocks everything", () => {
    const result = hiddenChatsByModeration([{ scope: "global", scope_id: "chat-1", },],);

    expect(result.globallyBlocked,).toBe(true,);
    expect(result.blockedChatIds.size,).toBe(0,);
  });

  test("chat rows collect ids and drop null scope ids", () => {
    const result = hiddenChatsByModeration([
      { scope: "chat", scope_id: "chat-1", },
      { scope: "chat", scope_id: null, },
      { scope: "other", scope_id: "chat-2", },
    ],);

    expect(result.globallyBlocked,).toBe(false,);
    expect(result.blockedChatIds,).toEqual(new Set(["chat-1",],),);
  });
});

describe("chatsWithoutModerationBlock", () => {
  let db: Kysely<DB>;
  const ownerId = crypto.randomUUID();
  const viewerId = crypto.randomUUID();
  const blockedChatId = crypto.randomUUID();
  const otherChatId = crypto.randomUUID();

  async function visibleChatIds(): Promise<string[]> {
    const rows = await db
      .selectFrom("chats",)
      .select("chats.id as id",)
      .where(chatsWithoutModerationBlock(viewerId,),)
      .orderBy("chats.id",)
      .execute();

    return rows.map((row,) => row.id);
  }

  beforeEach(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertUsers(db, "viewer", "Viewer", { id: viewerId, } as never,);
    await insertChats(db, "Blocked", ownerId, { id: blockedChatId, } as never,);
    await insertChats(db, "Other", ownerId, { id: otherChatId, } as never,);
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  test("no rows: every chat visible", async () => {
    expect(await visibleChatIds(),).toEqual([blockedChatId, otherChatId,].sort(),);
  });

  test("chat-scoped block hides only that chat", async () => {
    await insertModerationActions(db, "block", viewerId, ownerId, "spam", "chat", {
      scope_id: blockedChatId,
    },);

    expect(await visibleChatIds(),).toEqual([otherChatId,],);
  });

  test("global ban hides every chat", async () => {
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "global", {
      scope_id: blockedChatId,
    },);

    expect(await visibleChatIds(),).toEqual([],);
  });

  test("revoked and expired rows hide nothing", async () => {
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "chat", {
      scope_id: blockedChatId,
      deleted_at: new Date().toISOString(),
    },);

    await insertModerationActions(db, "block", viewerId, ownerId, "spam", "chat", {
      scope_id: blockedChatId,
      expires_at: "2000-01-01T00:00:00.000Z",
    },);

    expect(await visibleChatIds(),).toEqual([blockedChatId, otherChatId,].sort(),);
  });
});
