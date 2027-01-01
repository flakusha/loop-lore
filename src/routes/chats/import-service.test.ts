// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Import service: file-supplied identity is ignored, and speakers resolve to
 * actors the importing user owns.
 */
import { describe, expect, test, } from "bun:test";
import type { ImportedChat, } from "../../chat/import/types";
import type { Config, } from "../../config/schema";
import { AssetType, MessageRole, MessageVisibility, } from "../../db/enums";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertAssets, insertUsers, } from "../../test-utils/insert-helpers";
import { importChat, } from "./import-service";

const testConfig = {
  assistant: { enabled: false, },
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
  generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
  nsfw: { allowNsfw: true, nsfwMinAge: 18, },
} as unknown as Config;

const IMPORTED: ImportedChat = {
  format: "loop-lore",
  name: "Shared Merlin",
  type: "direct",
  mode: "story",
  authorNote: null,
  messages: [{
    role: MessageRole.Character,
    speaker: "Merlin",
    isUser: false,
    content: "Well met",
    createdAt: "2024-01-02 03:04:05",
    visibility: MessageVisibility.Visible,
  },],
  skipped: 0,
  warnings: [],
};

describe("importChat", () => {
  test("never reuses another user's same-named character actor", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertUsers(db, "bob", "Bob", { id: "u2", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);
    await insertActors(db, "Merlin", { id: "bob-merlin", actor_type: "character", user_id: "u2", owner_id: "u2", },);

    const result = await importChat({ database: db, config: testConfig, userId: "u1", imported: IMPORTED, },);

    const chat = await db.selectFrom("chats",).select(["created_by", "name",],)
      .where("id", "=", result.chatId,).executeTakeFirstOrThrow();

    expect(chat,).toMatchObject({ created_by: "u1", name: "Shared Merlin", },);

    const merlins = await db.selectFrom("actors",).select(["id", "owner_id",],)
      .where("display_name", "=", "Merlin",).execute();

    expect(merlins.map((actor,) => actor.owner_id).sort(),).toEqual(["u1", "u2",],);

    const ownMerlin = merlins.find((actor,) => actor.owner_id === "u1");
    const messages = await db.selectFrom("messages",).select(["actor_id", "content_plaintext",],)
      .where("chat_id", "=", result.chatId,).execute();

    expect(messages,).toEqual([{ actor_id: ownMerlin!.id, content_plaintext: "Well met", },],);

    await db.destroy();
  });

  test("rolls back the chat and every message when a message insert fails", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);

    let messageInserts = 0;
    const failing = db.withPlugin({
      transformQuery: ({ node, },) => {
        if (node.kind === "InsertQueryNode" && node.into?.table.identifier.name === "messages") {
          messageInserts += 1;
          if (messageInserts === 1) { throw new Error("forced message insert failure",); }
        }

        return node;
      },
      transformResult: async ({ result, },) => await result,
    },);

    const imported: ImportedChat = {
      ...IMPORTED,
      messages: [
        {
          role: MessageRole.Character,
          speaker: "Merlin",
          isUser: false,
          content: "first",
          createdAt: "2024-01-02 03:04:05",
          visibility: MessageVisibility.Visible,
        },
        {
          role: MessageRole.Character,
          speaker: "Merlin",
          isUser: false,
          content: "second",
          createdAt: "2024-01-02 03:04:06",
          visibility: MessageVisibility.Visible,
        },
      ],
    };

    await expect(importChat({ database: failing, config: testConfig, userId: "u1", imported, },),)
      .rejects.toThrow("forced message insert failure",);

    expect(await db.selectFrom("chats",).select("id",).execute(),).toEqual([],);
    expect(await db.selectFrom("messages",).select("id",).execute(),).toEqual([],);
    expect(
      await db.selectFrom("actors",).select("id",).where("display_name", "=", "Merlin",).execute(),
    ).toEqual([],);

    await db.destroy();
  });

  test("rolls back the whole import when an attachment link fails", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);
    const owned = await insertAssets(db, "u1", "owned.png", "image/png", AssetType.Image, 10, "owned.png",);

    const failing = db.withPlugin({
      transformQuery: ({ node, },) => {
        if (node.kind === "InsertQueryNode" && node.into?.table.identifier.name === "asset_links") {
          throw new Error("forced attachment link failure",);
        }

        return node;
      },
      transformResult: async ({ result, },) => await result,
    },);

    const imported: ImportedChat = {
      ...IMPORTED,
      messages: [{ ...IMPORTED.messages[0]!, attachments: [{ assetId: owned, },], },],
    };

    await expect(importChat({ database: failing, config: testConfig, userId: "u1", imported, },),)
      .rejects.toThrow("forced attachment link failure",);

    expect(await db.selectFrom("chats",).select("id",).execute(),).toEqual([],);
    expect(await db.selectFrom("messages",).select("id",).execute(),).toEqual([],);
    expect(await db.selectFrom("asset_links",).select("asset_id",).execute(),).toEqual([],);

    await db.destroy();
  });

  test("normalizes the imported author's note (trimmed, blank -> null)", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);

    const readNote = async (chatId: string,) =>
      (await db.selectFrom("chats",).select("author_note",).where("id", "=", chatId,)
        .executeTakeFirstOrThrow()).author_note;

    const noted = await importChat({
      database: db,
      config: testConfig,
      userId: "u1",
      imported: { ...IMPORTED, authorNote: "  keep it terse  ", },
    },);

    expect(await readNote(noted.chatId,),).toBe("keep it terse",);

    const blank = await importChat({
      database: db,
      config: testConfig,
      userId: "u1",
      imported: { ...IMPORTED, authorNote: "   \n\t ", },
    },);

    expect(await readNote(blank.chatId,),).toBeNull();

    await db.destroy();
  });

  test("batches attachment links and writes one attachment JSON update per message", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);
    const first = await insertAssets(db, "u1", "first.png", "image/png", AssetType.Image, 10, "first.png",);
    const second = await insertAssets(db, "u1", "second.png", "image/png", AssetType.Image, 10, "second.png",);

    const counts = { linkInserts: 0, attachmentUpdates: 0, };
    const counting = db.withPlugin({
      transformQuery: ({ node, },) => {
        if (node.kind === "InsertQueryNode" && node.into?.table.identifier.name === "asset_links") {
          counts.linkInserts += 1;
        }

        // The attachment JSON write is the only UPDATE an import runs.
        if (node.kind === "UpdateQueryNode") {
          counts.attachmentUpdates += 1;
        }

        return node;
      },
      transformResult: async ({ result, },) => await result,
    },);

    const imported: ImportedChat = {
      ...IMPORTED,
      messages: [
        {
          ...IMPORTED.messages[0]!,
          content: "one",
          attachments: [{ assetId: first, }, { assetId: second, },],
        },
        { ...IMPORTED.messages[0]!, content: "two", attachments: [{ assetId: first, },], },
      ],
    };

    const result = await importChat({ database: counting, config: testConfig, userId: "u1", imported, },);

    // One multi-row asset_links insert for both messages, one batched
    // CASE update writing both messages\u0027 attachment JSON.
    expect(counts.linkInserts,).toBe(1,);
    expect(counts.attachmentUpdates,).toBe(1,);

    const links = await db.selectFrom("asset_links",).select("asset_id",).execute();
    const messages = await db.selectFrom("messages",).select("attachments",)
      .where("chat_id", "=", result.chatId,).orderBy("content_plaintext",).execute();

    expect(links.map((l,) => l.asset_id).sort(),).toEqual([first, first, second,].sort(),);
    expect(messages.map((m,) => JSON.parse(m.attachments ?? "[]",)),).toEqual([
      [
        { assetId: first, order: 0, caption: "", label: "message-attachment", },
        { assetId: second, order: 1, caption: "", label: "message-attachment", },
      ],
      [{ assetId: first, order: 0, caption: "", label: "message-attachment", },],
    ],);

    await db.destroy();
  });

  test("restores only owned attachments and warns about the rest", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertUsers(db, "bob", "Bob", { id: "u2", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);
    const owned = await insertAssets(db, "u1", "owned.png", "image/png", AssetType.Image, 10, "owned.png",);
    const foreign = await insertAssets(db, "u2", "foreign.png", "image/png", AssetType.Image, 10, "foreign.png",);

    const imported: ImportedChat = {
      ...IMPORTED,
      messages: [{
        ...IMPORTED.messages[0]!,
        attachments: [
          { assetId: owned, order: 1, caption: "map", label: "image", },
          { assetId: owned, caption: "duplicate", },
          { assetId: foreign, },
          { assetId: "missing-asset", },
        ],
      },],
    };

    const result = await importChat({ database: db, config: testConfig, userId: "u1", imported, },);
    const message = await db.selectFrom("messages",).select(["id", "attachments",],)
      .where("chat_id", "=", result.chatId,).executeTakeFirstOrThrow();

    expect(JSON.parse(message.attachments ?? "[]",),).toEqual([
      { assetId: owned, order: 1, caption: "map", label: "image", },
    ],);

    expect(
      await db.selectFrom("asset_links",).select(["asset_id", "entity_id",],).execute(),
    ).toEqual([{ asset_id: owned, entity_id: message.id, },],);

    expect(result.warnings.some((w,) => w.includes("2 attachment(s) could not be restored",)),).toBe(true,);

    await db.destroy();
  });
});
