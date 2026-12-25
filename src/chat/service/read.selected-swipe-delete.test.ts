// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pins the readback clamp of `selected_swipe_index` when variant rows are
 * deleted. There is no dedicated variant-delete endpoint: variant rows go
 * through the generic message delete paths (DELETE /api/v1/messages/:id —
 * hard delete wipes the row, the default path sets visibility
 * `hidden_by_user`), so the persisted selection on the parent must never
 * address a row that no longer exists. read.ts clamps against the VISIBLE
 * sibling set: NULL → 0, min(idx, count-1), 0 when no visible siblings.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { ChatParticipantRole, MessageRole, MessageVisibility, } from "../../db/enums";
import { createLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { listMessages, } from "./read";

describe("listMessages — selected_swipe_index clamp on variant delete", () => {
  let tdb: TestDb;
  let ownerId: string;

  beforeEach(async () => {
    createLogger({ level: "error", },);
    tdb = await createTestDb();
    ownerId = randomUUID();
    await insertUsers(tdb.db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertActors(tdb.db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
  },);

  afterEach(async () => {
    await tdb.db.destroy();
  },);

  /** Fresh chat with a parent carrying `selected` visible swipe variants. */
  const setupVariants = async (selected: number, count: number,) => {
    const db = tdb.db;
    const chatId = randomUUID();
    await insertChats(db, "Variants", ownerId, { id: chatId, type: "direct", mode: "direct", } as never,);
    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: ChatParticipantRole.Owner, } as never,);

    const parent = await insertMessages(
      db,
      chatId,
      ownerId,
      MessageRole.User,
      "parent",
      { selected_swipe_index: selected, } as never,
    );

    const variantIds: string[] = [];
    for (let i = 0; i < count; i++) {
      variantIds.push(
        await insertMessages(
          db,
          chatId,
          ownerId,
          MessageRole.User,
          `s${i}`,
          { parent_id: parent, swipe_index: i, } as never,
        ),
      );
    }

    return { db, chatId, parent, variantIds, };
  };

  /**
   * The parent row itself carries no variantIndex in readback — the clamp
   * result is attached to its child rows — so the caller passes any one
   * still-present variant row id to observe the parent clamp state.
   */
  const readVariantState = async (
    chatId: string,
    variantRowId: string,
  ): Promise<{ variantIndex?: number; totalVariants?: number }> => {
    const { data, } = await listMessages(tdb.db, { chatId, pageSize: 200, },);
    const row = data.find((m,) => m.id === variantRowId);
    return {
      variantIndex: row?.variantIndex as number | undefined,
      totalVariants: row?.totalVariants as number | undefined,
    };
  };

  test("deleting the selected variant clamps readback to the last remaining visible sibling", async () => {
    // 3 visible variants, selection at index 2 (the top one).
    const { chatId, variantIds, } = await setupVariants(2, 3,);
    expect(await readVariantState(chatId, variantIds[0]!,),)
      .toMatchObject({ variantIndex: 2, totalVariants: 3, },);

    // Same hard delete the DELETE /messages/:id?hard=true route performs.
    await tdb.db.deleteFrom("messages",).where("id", "=", variantIds[2]!,).execute();

    // 2 variants remain → clamped to count-1 = 1, never the stale 2.
    expect(await readVariantState(chatId, variantIds[0]!,),)
      .toMatchObject({ variantIndex: 1, totalVariants: 2, },);
  });

  test("deleting a variant while index 0 is selected stays 0 when siblings remain", async () => {
    const { chatId, variantIds, } = await setupVariants(0, 3,);
    await tdb.db.deleteFrom("messages",).where("id", "=", variantIds[1]!,).execute();
    expect(await readVariantState(chatId, variantIds[0]!,),)
      .toMatchObject({ variantIndex: 0, totalVariants: 2, },);
  });

  test("deleting down to a single remaining variant clamps a >0 selection to 0", async () => {
    const { chatId, variantIds, } = await setupVariants(2, 3,);
    await tdb.db.deleteFrom("messages",).where("id", "=", variantIds[2]!,).execute();
    await tdb.db.deleteFrom("messages",).where("id", "=", variantIds[1]!,).execute();
    expect(await readVariantState(chatId, variantIds[0]!,),)
      .toMatchObject({ variantIndex: 0, totalVariants: 1, },);
  });

  test("deleting ALL variants never resurrects the stale index (no visible siblings branch)", async () => {
    // listMessages only attaches variantIndex to surviving child rows, so
    // once every variant row is gone there is no observer row — pin that a
    // freshly inserted variant reads the clamped 0, never the stale index.
    const { chatId, parent, variantIds, } = await setupVariants(1, 2,);
    for (const id of variantIds) {
      await tdb.db.deleteFrom("messages",).where("id", "=", id,).execute();
    }

    const fresh = await insertMessages(
      tdb.db,
      chatId,
      ownerId,
      MessageRole.User,
      "fresh",
      { parent_id: parent, swipe_index: 5, } as never,
    );

    expect(await readVariantState(chatId, fresh,),)
      .toMatchObject({ variantIndex: 0, totalVariants: 1, },);
  });

  test("deleting a lower-index NON-selected variant clamps the readback against the shrunken set", async () => {
    // OUT-OF-BAND row removal (raw DB delete, bypassing the delete routes):
    // read.ts clamps the persisted index against the visible sibling count
    // only. Route-level deletes/hides go through routes/messages/swipe-selection.ts,
    // which shifts the persisted index itself (see swipe-selection.test.ts);
    // this test pins only the readback backstop for rows removed directly.
    const { chatId, variantIds, } = await setupVariants(2, 3,);
    await tdb.db.deleteFrom("messages",).where("id", "=", variantIds[0]!,).execute();
    expect(await readVariantState(chatId, variantIds[1]!,),)
      .toMatchObject({ variantIndex: 1, totalVariants: 2, },);
  });

  test("soft-hiding a variant via the default delete path also shrinks the visible clamp set", async () => {
    // The route's non-hard delete sets visibility hidden_by_user, which
    // removes the row from the visible-sibling set the clamp uses.
    const { chatId, variantIds, } = await setupVariants(2, 3,);
    await tdb.db
      .updateTable("messages",)
      .set({ visibility: MessageVisibility.HiddenByUser, hidden_by: ownerId, },)
      .where("id", "=", variantIds[2]!,)
      .execute();

    expect(await readVariantState(chatId, variantIds[0]!,),)
      .toMatchObject({ variantIndex: 1, totalVariants: 2, },);
  });
});
