// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import { MessageRole, MessageStatus, MessageVisibility, } from "../../db/enums";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { collectChatExport, } from "./collect";

const testConfig = {
  generation: { regexTransforms: [], },
} as unknown as Config;

describe("collectChatExport", () => {
  test("collects only confirmed visible chat roles in timestamp order with attachments", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);
    await insertActors(db, "Merlin", {
      id: "merlin",
      actor_type: "character",
      user_id: "u1",
      owner_id: "u1",
    },);

    const chatId = await insertChats(db, "Export chat", "u1", {
      id: "chat-1",
      type: "direct",
      mode: "story",
      created_at: "2024-01-01 00:00:00",
      author_note: "note",
    },);

    const attachments = JSON.stringify([{ assetId: "asset-1", order: 0, caption: "map", label: "image", },],);
    await insertMessages(db, chatId, "u1", MessageRole.User, "second", {
      id: "m1",
      created_at: "2024-01-01 00:00:02",
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
      attachments,
      model_id: "model-x",
      token_count_total: 3,
    },);

    await insertMessages(db, chatId, "merlin", MessageRole.Character, "first", {
      id: "m2",
      created_at: "2024-01-01 00:00:01",
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
    },);

    await insertMessages(db, chatId, "u1", MessageRole.User, "hidden", {
      id: "m3",
      created_at: "2024-01-01 00:00:03",
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.HiddenByUser,
    },);

    await insertMessages(db, chatId, "u1", MessageRole.Assistant, "pending", {
      id: "m4",
      created_at: "2024-01-01 00:00:04",
      status: MessageStatus.Sending,
      visibility: MessageVisibility.Visible,
    },);

    await insertMessages(db, chatId, "u1", MessageRole.System, "system", {
      id: "m5",
      created_at: "2024-01-01 00:00:05",
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
    },);

    const data = await collectChatExport(db, chatId, testConfig,);

    expect(data?.chat,).toMatchObject({
      id: "chat-1",
      name: "Export chat",
      type: "direct",
      mode: "story",
      author_note: "note",
    },);

    expect(data?.messages.map((m,) => m.id),).toEqual(["m2", "m1",],);
    expect(data?.messages[1],).toMatchObject({
      content: "second",
      role: MessageRole.User,
      display_name: "Ada",
      model_id: "model-x",
      token_count_total: 3,
      attachments: [{ assetId: "asset-1", order: 0, caption: "map", label: "image", },],
    },);

    await db.destroy();
  });

  test("restricts messages to the requested ids", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);
    const chatId = await insertChats(db, "Bulk chat", "u1", { id: "chat-2", },);
    await insertMessages(db, chatId, "u1", MessageRole.User, "one", {
      id: "m1",
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
    },);

    await insertMessages(db, chatId, "u1", MessageRole.User, "two", {
      id: "m2",
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
    },);

    const selected = await collectChatExport(db, chatId, testConfig, ["m2", "m2",],);
    expect(selected?.messages.map((m,) => m.id),).toEqual(["m2",],);

    const empty = await collectChatExport(db, chatId, testConfig, [],);
    expect(empty?.messages,).toEqual([],);

    await db.destroy();
  });

  test("returns null when the chat does not exist", async () => {
    const { db, } = await createTestDb();

    expect(await collectChatExport(db, "missing", testConfig,),).toBeNull();

    await db.destroy();
  });
});
