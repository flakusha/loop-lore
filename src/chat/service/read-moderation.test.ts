// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression test: a banned participant must not read a public chat's
 * messages through the public branch of `getMessageWithAccess`.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ChatVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertModerationActions,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { getMessageWithAccess, } from "./read";

describe("getMessageWithAccess — banned participant on a public chat", () => {
  let db: Kysely<DB>;
  const ownerId = crypto.randomUUID();
  const viewerId = crypto.randomUUID();
  const chatId = crypto.randomUUID();
  const messageId = crypto.randomUUID();

  beforeEach(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertUsers(db, "viewer", "Viewer", { id: viewerId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(db, "Viewer", { id: viewerId, user_id: viewerId, owner_id: viewerId, } as never,);
    await insertChats(db, "Public Chat", ownerId, {
      id: chatId,
      visibility: ChatVisibility.Public,
    } as never,);

    await insertMessages(db, chatId, ownerId, "user", "hello", {
      id: messageId,
      visibility: "visible",
    } as never,);

    await insertChatParticipants(db, chatId, viewerId, { role_in_chat: "member", },);
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  test("denies a banned participant", async () => {
    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "chat", { scope_id: chatId, },);

    expect(await getMessageWithAccess(db, messageId, viewerId, "user",),).toEqual({
      code: "forbidden",
      message: "User is banned",
    },);
  });

  test("allows an un-banned participant", async () => {
    const result = await getMessageWithAccess(db, messageId, viewerId, "user",);

    expect((result as { id?: string }).id,).toBe(messageId,);
  });

  test("denies a banned author of the message", async () => {
    const ownMessageId = crypto.randomUUID();
    await insertMessages(db, chatId, viewerId, "user", "mine", {
      id: ownMessageId,
      visibility: "visible",
    } as never,);

    await insertModerationActions(db, "ban", viewerId, ownerId, "spam", "chat", { scope_id: chatId, },);

    expect(await getMessageWithAccess(db, ownMessageId, viewerId, "user",),).toEqual({
      code: "forbidden",
      message: "User is banned",
    },);
  });
});

describe("getMessageWithAccess — moderator-hidden author shortcut", () => {
  let db: Kysely<DB>;
  const ownerId = crypto.randomUUID();
  const authorId = crypto.randomUUID();
  const chatId = crypto.randomUUID();

  beforeEach(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertUsers(db, "author", "Author", { id: authorId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(
      db,
      "Author",
      { id: authorId, user_id: authorId, owner_id: authorId, } as never,
    );

    await insertChats(db, "Public Chat", ownerId, {
      id: chatId,
      visibility: ChatVisibility.Public,
    } as never,);

    await insertChatParticipants(db, chatId, authorId, { role_in_chat: "member", },);
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  test("denies author reading own moderator-hidden message", async () => {
    const hiddenId = crypto.randomUUID();
    await insertMessages(db, chatId, authorId, "user", "oops", {
      id: hiddenId,
      visibility: "hidden_by_moderator",
    } as never,);

    expect(await getMessageWithAccess(db, hiddenId, authorId, "user",),).toEqual({
      code: "not_found",
      message: "Message not found",
    },);
  });

  test("allows author reading own visible message", async () => {
    const visibleId = crypto.randomUUID();
    await insertMessages(db, chatId, authorId, "user", "ok", {
      id: visibleId,
      visibility: "visible",
    } as never,);

    const result = await getMessageWithAccess(db, visibleId, authorId, "user",);
    expect(result,).toMatchObject({ id: visibleId, },);
  });
});
