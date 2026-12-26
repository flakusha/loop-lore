// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for findLastImageMessage — the shared last-image lookup used by
 * /caption and /imgedit. Pins the "most recent per ctx order" selection with
 * a single joined query.
 */
import { describe, expect, test, } from "bun:test";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssetLinks,
  insertAssets,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { findLastImageMessage, } from "./find-last-image";

/** Seed the FK parents (user, actor, chat) the message rows reference. */
async function seedParents(db: Awaited<ReturnType<typeof createTestDb>>["db"],): Promise<void> {
  await insertUsers(db, "user-1", "User 1", { id: "user-1", },);
  await insertActors(db, "Sender", { id: "actor-1", user_id: "user-1", owner_id: "user-1", },);
  await insertChats(db, "Chat", "user-1", { id: "chat-1", },);
}

describe("findLastImageMessage", () => {
  test("returns null without querying when there are no messages", async () => {
    const { db, } = await createTestDb();
    expect(await findLastImageMessage(db, undefined,),).toBeNull();
    expect(await findLastImageMessage(db, [],),).toBeNull();
  });

  test("picks the most recent image message walking the list from the end", async () => {
    const { db, } = await createTestDb();
    await seedParents(db,);
    await insertAssets(db, "user-1", "old.png", "image/png", "image", 10, "p/old.png", { id: "asset-old", },);
    await insertAssets(db, "user-1", "new.png", "image/png", "image", 10, "p/new.png", { id: "asset-new", },);
    await insertAssets(db, "user-1", "note.txt", "text/plain", "other", 10, "p/note.txt", { id: "asset-txt", },);
    await insertMessages(db, "chat-1", "actor-1", "user", "old text", { id: "msg-1", },);
    await insertMessages(db, "chat-1", "actor-1", "user", "mid text", { id: "msg-2", },);
    await insertMessages(db, "chat-1", "actor-1", "user", "last text", { id: "msg-3", },);
    await insertAssetLinks(db, "asset-old", "message", "msg-1",);
    await insertAssetLinks(db, "asset-new", "message", "msg-2",);
    await insertAssetLinks(db, "asset-txt", "message", "msg-3",);

    const hit = await findLastImageMessage(db, [
      { id: "msg-1", },
      { id: "msg-2", },
      { id: "msg-3", },
    ],);

    // msg-3 only carries a non-image asset, so msg-2 is the newest image.
    expect(hit,).toEqual({ messageId: "msg-2", assetId: "asset-new", },);
  });

  test("returns null when no context message carries an image", async () => {
    const { db, } = await createTestDb();
    await seedParents(db,);
    await insertAssets(db, "user-1", "note.txt", "text/plain", "other", 10, "p/note.txt", { id: "asset-txt", },);
    await insertMessages(db, "chat-1", "actor-1", "user", "plain text", { id: "msg-1", },);
    await insertAssetLinks(db, "asset-txt", "message", "msg-1",);

    expect(
      await findLastImageMessage(db, [{ id: "msg-1", },],),
    ).toBeNull();
  });
});
