// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Import attachment restore: every message keeps its own attachment JSON,
 * including across the 100-message CASE update chunks.
 */
import { describe, expect, test, } from "bun:test";
import { AssetType, MessageRole, } from "../../db/enums";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssets,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { restoreAttachments, } from "./import-attachments";

interface WorkEntry {
  messageId: string;
  attachments: { assetId: string; order?: number; caption?: string; label?: string }[];
}

describe("restoreAttachments", () => {
  test("writes each message its own attachment JSON across chunk boundaries", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "ada", "Ada", { id: "u1", },);
    await insertActors(db, "Ada", { id: "u1", user_id: "u1", owner_id: "u1", },);
    const chatId = await insertChats(db, "Attachments", "u1",);

    const expected: Record<string, unknown[]> = {};
    const work: WorkEntry[] = [];
    for (let i = 0; i < 105; i += 1) {
      const assetId = await insertAssets(
        db,
        "u1",
        `a-${i}.png`,
        "image/png",
        AssetType.Image,
        10,
        `a-${i}.png`,
      );

      const messageId = await insertMessages(
        db,
        chatId,
        "u1",
        MessageRole.Character,
        `m${i}`,
        { id: `m-${i}`, },
      );

      const attachments: WorkEntry["attachments"] = [{
        assetId,
        caption: `caption ${i}`,
        label: `label ${i}`,
      },];

      if (i === 1) {
        const extra = await insertAssets(
          db,
          "u1",
          "a-1b.png",
          "image/png",
          AssetType.Image,
          10,
          "a-1b.png",
        );

        attachments.push({ assetId: extra, order: 1, caption: "caption 1 second", label: "label 1 second", },);
      }

      work.push({ messageId, attachments, },);
      expected[messageId] = attachments.map((a, order,) => ({
        assetId: a.assetId,
        order: a.order ?? order,
        caption: a.caption ?? "",
        label: a.label ?? "message-attachment",
      }));
    }

    const owned = new Set(work.flatMap((entry,) => entry.attachments.map((a,) => a.assetId)),);

    const unrestored = await restoreAttachments(db, work, owned,);

    expect(unrestored,).toBe(0,);

    for (const { messageId, } of work) {
      const row = await db.selectFrom("messages",).select("attachments",)
        .where("id", "=", messageId,).executeTakeFirstOrThrow();

      expect(JSON.parse(row.attachments!,),).toEqual(expected[messageId],);
    }

    await db.destroy();
  });
});
