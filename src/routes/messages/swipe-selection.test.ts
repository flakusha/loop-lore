// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route-level coverage for the swipe-selection invariant: deleting or
 * hiding a swipe variant row (single DELETE route and bulk-delete route)
 * must keep the parent's persisted `selected_swipe_index` addressing the
 * same visible variant. These tests assert the PARENT ROW's persisted index
 * directly — read.ts additionally clamps on readback as a backstop.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { ChatParticipantRole, MessageRole, MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { archivingRoutes, } from "./archiving";
import { bulkRoutes, } from "./bulk";
import { captureVariantPosition, shiftSelectionAfterRemoval, } from "./swipe-selection";
import { updateRoutes, } from "./update";

const testConfig = {} as Config;

/** Parent row's persisted selection, read straight from the table. */
async function persistedSelection(db: Kysely<DB>, parentId: string,): Promise<number | null> {
  const row = await db
    .selectFrom("messages",)
    .select("selected_swipe_index",)
    .where("id", "=", parentId,)
    .executeTakeFirst();

  return row?.selected_swipe_index ?? null;
}

describe("swipe variant removal keeps the parent selection consistent", () => {
  let db: Kysely<DB>;
  const owner = uid();
  let updateApp: Elysia;
  let bulkApp: Elysia;
  let archiveApp: Elysia;
  let chatSeq = 0;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `user-${owner}`, "Owner", { id: owner, } as never,);
    await insertActors(db, "Owner", { id: owner, user_id: owner, owner_id: owner, } as never,);
    updateApp = new Elysia({ name: "test-swipe-update", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(updateRoutes({ database: db, config: testConfig, },),) as unknown as Elysia;

    bulkApp = new Elysia({ name: "test-swipe-bulk", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(bulkRoutes({ database: db, config: testConfig, },),) as unknown as Elysia;

    archiveApp = new Elysia({ name: "test-swipe-archive", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(archivingRoutes({ database: db, config: testConfig, },),) as unknown as Elysia;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /** Fresh chat + parent with `count` visible variants at swipe_index 0..count-1. */
  async function setupVariants(selected: number, count: number,): Promise<{
    chatId: string;
    parentId: string;
    variantIds: string[];
  }> {
    chatSeq += 1;
    const chatId = uid();
    await insertChats(db, `Swipe ${chatSeq}`, owner, {
      id: chatId,
      type: "direct",
      mode: "direct",
    } as never,);

    await db
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: owner, role_in_chat: ChatParticipantRole.Owner, },)
      .execute();

    const parentId = await insertMessages(
      db,
      chatId,
      owner,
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
          owner,
          MessageRole.User,
          `v${i}`,
          { parent_id: parentId, swipe_index: i, } as never,
        ),
      );
    }

    return { chatId, parentId, variantIds, };
  }

  async function deleteVariant(id: string, hard = false,): Promise<void> {
    const res = await updateApp.handle(
      new Request(`http://localhost/api/messages/${id}${hard ? "?hard=true" : ""}`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(204,);
  }

  test("deleting the selected middle variant keeps the selection at the same position", async () => {
    const { parentId, variantIds, } = await setupVariants(1, 3,);
    await deleteVariant(variantIds[1]!, true,);
    // v2 shifted into position 1; the selection now addresses it.
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("deleting the last variant clamps the selection to the previous one", async () => {
    const { parentId, variantIds, } = await setupVariants(2, 3,);
    await deleteVariant(variantIds[2]!, true,);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("deleting a lower-index non-selected variant shifts the selection down", async () => {
    const { parentId, variantIds, } = await setupVariants(2, 3,);
    await deleteVariant(variantIds[0]!, true,);
    // The selected variant moved from position 2 to position 1.
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("deleting a higher-index non-selected variant leaves the selection alone", async () => {
    const { parentId, variantIds, } = await setupVariants(0, 3,);
    await deleteVariant(variantIds[2]!, true,);
    expect(await persistedSelection(db, parentId,),).toBe(0,);
  });

  test("deleting the only remaining variant resets the selection to 0", async () => {
    const { parentId, variantIds, } = await setupVariants(0, 1,);
    await deleteVariant(variantIds[0]!, true,);
    // read.ts resolves an empty visible set to index 0; the persisted row
    // is reset to the same value so no stale index survives.
    expect(await persistedSelection(db, parentId,),).toBe(0,);
  });

  test("soft-hiding the selected variant moves the selection like a delete", async () => {
    const { parentId, variantIds, } = await setupVariants(1, 3,);
    await deleteVariant(variantIds[1]!,);
    const row = await db
      .selectFrom("messages",)
      .select("visibility",)
      .where("id", "=", variantIds[1]!,)
      .executeTakeFirst();

    expect(row?.visibility,).toBe("hidden_by_user",);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("soft-hiding a lower-index non-selected variant shifts the selection down", async () => {
    const { parentId, variantIds, } = await setupVariants(2, 3,);
    await deleteVariant(variantIds[0]!,);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("soft-hiding a higher-index non-selected variant leaves the selection alone", async () => {
    const { parentId, variantIds, } = await setupVariants(1, 3,);
    await deleteVariant(variantIds[2]!,);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("bulk delete applies the same rule across multiple variants of one parent", async () => {
    const { chatId, parentId, variantIds, } = await setupVariants(2, 3,);
    const res = await bulkApp.handle(
      new Request(`http://localhost/api/chats/${chatId}/messages/bulk/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ ids: [variantIds[0]!, variantIds[2]!,], hard: true, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const result = (await res.json()) as { succeeded: string[] };
    expect(result.succeeded,).toEqual([variantIds[0]!, variantIds[2]!,],);
    // v0 removal shifts 2 -> 1; v2 removal (then at position 1, one visible
    // left) lands on min(1, 0) = 0 — the sole survivor v1.
    expect(await persistedSelection(db, parentId,),).toBe(0,);
  });

  test("bulk soft delete shifts the selection the same way", async () => {
    const { chatId, parentId, variantIds, } = await setupVariants(1, 3,);
    const res = await bulkApp.handle(
      new Request(`http://localhost/api/chats/${chatId}/messages/bulk/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ ids: [variantIds[0],], },),
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await persistedSelection(db, parentId,),).toBe(0,);
  });

  test("deleting a plain message without a parent does not touch any selection", async () => {
    const { chatId, parentId, } = await setupVariants(1, 2,);
    const plain = await insertMessages(db, chatId, owner, MessageRole.User, "plain",);
    await deleteVariant(plain, true,);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("PUT /visibility hiding a selected variant applies the same rule", async () => {
    const { parentId, variantIds, } = await setupVariants(1, 3,);
    const res = await updateApp.handle(
      new Request(`http://localhost/api/messages/${variantIds[1]}/visibility`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ visibility: MessageVisibility.HiddenByUser, },),
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("PUT /visibility hiding a higher-index variant leaves the selection alone", async () => {
    const { parentId, variantIds, } = await setupVariants(1, 3,);
    const res = await updateApp.handle(
      new Request(`http://localhost/api/messages/${variantIds[2]}/visibility`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ visibility: MessageVisibility.HiddenByUser, },),
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("archiving the selected variant moves the selection to a still-visible sibling", async () => {
    const { parentId, variantIds, } = await setupVariants(1, 3,);
    const res = await archiveApp.handle(
      new Request(`http://localhost/api/messages/${variantIds[1]}/archive`, { method: "POST", },),
    );

    expect(res.status,).toBe(200,);
    // The archived row leaves the visible set (auto_hidden); v2 shifts into
    // position 1 and the persisted selection must address it.
    const row = await db
      .selectFrom("messages",)
      .select("visibility",)
      .where("id", "=", variantIds[1]!,)
      .executeTakeFirst();

    expect(row?.visibility,).toBe("auto_hidden",);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });

  test("archiving a higher-index non-selected variant leaves the selection alone", async () => {
    const { parentId, variantIds, } = await setupVariants(1, 3,);
    const res = await archiveApp.handle(
      new Request(`http://localhost/api/messages/${variantIds[2]}/archive`, { method: "POST", },),
    );

    expect(res.status,).toBe(200,);
    expect(await persistedSelection(db, parentId,),).toBe(1,);
  });
});

describe("captureVariantPosition / shiftSelectionAfterRemoval", () => {
  let db: Kysely<DB>;
  const owner = uid();
  let chatSeq = 0;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `user-${owner}`, "Owner", { id: owner, } as never,);
    await insertActors(db, "Owner", { id: owner, user_id: owner, owner_id: owner, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /** Fresh chat + parent with `count` visible variants at swipe_index 0..count-1. */
  async function setupVariants(selected: number, count: number,): Promise<{
    chatId: string;
    parentId: string;
    variantIds: string[];
  }> {
    chatSeq += 1;
    const chatId = uid();
    await insertChats(db, `Swipe ${chatSeq}`, owner, {
      id: chatId,
      type: "direct",
      mode: "direct",
    } as never,);

    await db
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: owner, role_in_chat: ChatParticipantRole.Owner, },)
      .execute();

    const parentId = await insertMessages(
      db,
      chatId,
      owner,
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
          owner,
          MessageRole.User,
          `v${i}`,
          { parent_id: parentId, swipe_index: i, } as never,
        ),
      );
    }

    return { chatId, parentId, variantIds, };
  }

  test("capture returns null for a parentless, invisible, or unknown row", async () => {
    const { chatId, parentId, variantIds, } = await setupVariants(1, 3,);
    const plain = await insertMessages(db, chatId, owner, MessageRole.User, "plain",);

    expect(await captureVariantPosition(db, plain,),).toBeNull();
    expect(await captureVariantPosition(db, uid(),),).toBeNull();

    await db
      .updateTable("messages",)
      .set({ visibility: MessageVisibility.HiddenByUser, },)
      .where("id", "=", variantIds[1]!,)
      .execute();

    expect(await captureVariantPosition(db, variantIds[1]!,),).toBeNull();
    expect(await captureVariantPosition(db, parentId,),).toBeNull();
  });

  test("capture returns the visible-set ordinal of a variant", async () => {
    const { chatId, parentId, variantIds, } = await setupVariants(1, 3,);
    expect(await captureVariantPosition(db, variantIds[2]!,),).toEqual({
      chatId,
      parentId,
      position: 2,
    },);
  });

  test("shift is a no-op when the parent row does not exist", async () => {
    await expect(
      shiftSelectionAfterRemoval(db, { parentId: uid(), chatId: uid(), position: 1, },),
    ).resolves.toBeUndefined();
  });
});
