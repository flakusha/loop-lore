// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests for BUG-324a2c9: when a chat has an active conversation
 * branch, `listMessages` with no pinned parentId must serve the ACTIVE
 * BRANCH's root-to-tip path (so a branch switch swaps the displayed chain),
 * not every message row in the chat.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { ChatParticipantRole, MessageRole, MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { forkBranch, } from "./branches";
import { listMessages, } from "./read";

describe("listMessages — active branch path (BUG-324a2c9)", () => {
  let tdb: TestDb;
  let ownerId: string;
  let chatId: string;
  let rootId: string;
  let forkId: string;
  let branchTipId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    tdb = await createTestDb();
    const { db, } = tdb;

    ownerId = randomUUID();
    chatId = randomUUID();

    await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertChats(db, "Branched", ownerId, { id: chatId, type: "direct", mode: "direct", } as never,);
    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: ChatParticipantRole.Owner, } as never,);

    rootId = await insertMessages(db, chatId, ownerId, MessageRole.User, "root",);
    forkId = await insertMessages(
      db,
      chatId,
      ownerId,
      MessageRole.User,
      "fork point",
      { parent_id: rootId, } as never,
    );

    branchTipId = await insertMessages(
      db,
      chatId,
      ownerId,
      MessageRole.User,
      "branch tip",
      { parent_id: forkId, } as never,
    );

    const forked = await forkBranch(tdb.db, { chatId, messageId: forkId, actorId: ownerId, },);
    if ("code" in forked) { throw new Error(`fork failed: ${forked.code}`,); }
  },);

  afterAll(async () => {
    await tdb.db.destroy();
  },);

  test("unfiltered list serves the active branch's root-to-tip path only", async () => {
    const { data, total, } = await listMessages(tdb.db, { chatId, },);
    expect(total,).toBe(2,);
    expect(data.map((m,) => m.id),).toEqual([rootId, forkId,],);
    expect(data.map((m,) => m.id),).not.toContain(branchTipId,);
  });

  test("an explicit parentId filter bypasses the branch path", async () => {
    const { data, total, } = await listMessages(tdb.db, { chatId, parentId: rootId, },);
    expect(total,).toBe(1,);
    expect(data[0]?.id,).toBe(forkId,);
  });

  test("a chat without an active branch lists every visible message", async () => {
    const otherChat = randomUUID();
    const db: Kysely<DB> = tdb.db;
    await insertChats(db, "Plain", ownerId, { id: otherChat, type: "direct", mode: "direct", } as never,);
    await insertChatParticipants(db, otherChat, ownerId, { role_in_chat: ChatParticipantRole.Owner, } as never,);
    const m1 = await insertMessages(db, otherChat, ownerId, MessageRole.User, "one",);
    const m2 = await insertMessages(db, otherChat, ownerId, MessageRole.User, "two", { parent_id: m1, } as never,);

    const { data, total, } = await listMessages(db, { chatId: otherChat, },);
    expect(total,).toBe(2,);
    expect(data.map((m,) => m.id),).toEqual([m1, m2,],);
  });

  test("list readback honors persisted selected_swipe_index, clamped to visible siblings", async () => {
    const db: Kysely<DB> = tdb.db;
    const vc = randomUUID();
    await insertChats(db, "Variants", ownerId, { id: vc, type: "direct", mode: "direct", } as never,);
    await insertChatParticipants(db, vc, ownerId, { role_in_chat: ChatParticipantRole.Owner, } as never,);

    const parent = await insertMessages(
      db,
      vc,
      ownerId,
      MessageRole.User,
      "parent",
      { selected_swipe_index: 1, } as never,
    );

    const s0 = await insertMessages(
      db,
      vc,
      ownerId,
      MessageRole.User,
      "s0",
      { parent_id: parent, swipe_index: 0, } as never,
    );

    const s1 = await insertMessages(
      db,
      vc,
      ownerId,
      MessageRole.User,
      "s1",
      { parent_id: parent, swipe_index: 1, } as never,
    );

    const hidden = await insertMessages(
      db,
      vc,
      ownerId,
      MessageRole.User,
      "hidden",
      { parent_id: parent, swipe_index: 2, visibility: MessageVisibility.HiddenByModerator, } as never,
    );

    // A parent in another chat must not leak its selection into this chat.
    const otherChat = randomUUID();
    await insertChats(db, "Other", ownerId, { id: otherChat, type: "direct", mode: "direct", } as never,);
    const foreignParent = await insertMessages(
      db,
      otherChat,
      ownerId,
      MessageRole.User,
      "foreign",
      { selected_swipe_index: 1, } as never,
    );

    const f0 = await insertMessages(
      db,
      vc,
      ownerId,
      MessageRole.User,
      "f0",
      { parent_id: foreignParent, swipe_index: 0, } as never,
    );

    const f1 = await insertMessages(
      db,
      vc,
      ownerId,
      MessageRole.User,
      "f1",
      { parent_id: foreignParent, swipe_index: 1, } as never,
    );

    const rowFor = async (id: string,) => {
      const { data, } = await listMessages(db, { chatId: vc, pageSize: 200, },);
      return data.find((m,) => m.id === id);
    };

    // Persisted selection reflected; hidden sibling excluded from the count.
    expect(await rowFor(s0,),).toMatchObject({ variantIndex: 1, totalVariants: 2, },);
    expect(await rowFor(s1,),).toMatchObject({ variantIndex: 1, totalVariants: 2, },);
    expect(await rowFor(hidden,),).toBeUndefined();
    expect(await rowFor(f0,),).toMatchObject({ variantIndex: 0, },);
    expect(await rowFor(f1,),).toMatchObject({ variantIndex: 0, },);

    // NULL selection falls back to variant 0.
    await db.updateTable("messages",).set({ selected_swipe_index: null, },).where("id", "=", parent,).execute();
    expect(await rowFor(s1,),).toMatchObject({ variantIndex: 0, },);

    // Out-of-range selection clamps to the last visible sibling.
    await db.updateTable("messages",).set({ selected_swipe_index: 99, },).where("id", "=", parent,).execute();
    expect(await rowFor(s0,),).toMatchObject({ variantIndex: 1, totalVariants: 2, },);
  });

  test("fractional/NaN/negative pagination params are floored/clamped, not 500s", async () => {
    const paged = await listMessages(tdb.db, { chatId, page: 1.9, pageSize: 1.5, },);
    expect(paged.data,).toHaveLength(1,);
    const nanPaged = await listMessages(tdb.db, { chatId, page: Number.NaN, pageSize: Number.NaN, },);
    expect(nanPaged.data.length,).toBeGreaterThan(0,);
    const negative = await listMessages(tdb.db, { chatId, page: -3, pageSize: -5, },);
    expect(negative.data,).toHaveLength(1,);
  });

  test("SQL paging keeps root-to-tip order (not created_at) and visible-only total across pages", async () => {
    const db: Kysely<DB> = tdb.db;
    const deepChat = randomUUID();
    await insertChats(db, "Deep", ownerId, { id: deepChat, type: "direct", mode: "direct", } as never,);
    await insertChatParticipants(db, deepChat, ownerId, { role_in_chat: ChatParticipantRole.Owner, } as never,);
    // created_at DESCENDS along the path: created_at order would reverse it.
    const pRoot = await insertMessages(
      db,
      deepChat,
      ownerId,
      MessageRole.User,
      "p-root",
      { created_at: "2026-01-01T00:00:05.000Z", } as never,
    );

    const p1 = await insertMessages(
      db,
      deepChat,
      ownerId,
      MessageRole.User,
      "p1",
      { parent_id: pRoot, swipe_index: 0, created_at: "2026-01-01T00:00:04.000Z", } as never,
    );

    const pHidden = await insertMessages(
      db,
      deepChat,
      ownerId,
      MessageRole.User,
      "hidden",
      { parent_id: p1, visibility: MessageVisibility.HiddenByUser, created_at: "2026-01-01T00:00:03.000Z", } as never,
    );

    const p3 = await insertMessages(
      db,
      deepChat,
      ownerId,
      MessageRole.User,
      "p3",
      { parent_id: pHidden, swipe_index: 0, created_at: "2026-01-01T00:00:02.000Z", } as never,
    );

    const pTip = await insertMessages(
      db,
      deepChat,
      ownerId,
      MessageRole.User,
      "tip",
      { parent_id: p3, created_at: "2026-01-01T00:00:01.000Z", } as never,
    );

    // Off-path swipe siblings must never surface, only inflate variant counts.
    const altP1 = await insertMessages(
      db,
      deepChat,
      ownerId,
      MessageRole.User,
      "alt-p1",
      { parent_id: pRoot, swipe_index: 1, created_at: "2026-01-01T00:00:00.500Z", } as never,
    );

    const altP3 = await insertMessages(
      db,
      deepChat,
      ownerId,
      MessageRole.User,
      "alt-p3",
      { parent_id: pHidden, swipe_index: 1, created_at: "2026-01-01T00:00:00.250Z", } as never,
    );

    const forked = await forkBranch(db, { chatId: deepChat, messageId: pTip, actorId: ownerId, },);
    if ("code" in forked) { throw new Error(`fork failed: ${forked.code}`,); }

    const all = await listMessages(db, { chatId: deepChat, page: 1, pageSize: 10, },);
    expect(all.total,).toBe(4,);
    expect(all.data.map((m,) => m.id),).toEqual([pRoot, p1, p3, pTip,],);
    expect(all.data.map((m,) => m.id),).not.toContain(pHidden,);
    expect(all.data.map((m,) => m.id),).not.toContain(altP1,);
    expect(all.data.map((m,) => m.id),).not.toContain(altP3,);
    expect(all.data.find((m,) => m.id === p1)?.totalVariants,).toBe(2,);
    expect(all.data.find((m,) => m.id === p3)?.totalVariants,).toBe(2,);

    const page1 = await listMessages(db, { chatId: deepChat, page: 1, pageSize: 2, },);
    expect(page1.total,).toBe(4,);
    expect(page1.data.map((m,) => m.id),).toEqual([pRoot, p1,],);
    const page2 = await listMessages(db, { chatId: deepChat, page: 2, pageSize: 2, },);
    expect(page2.total,).toBe(4,);
    expect(page2.data.map((m,) => m.id),).toEqual([p3, pTip,],);
    const lastPartial = await listMessages(db, { chatId: deepChat, page: 2, pageSize: 3, },);
    expect(lastPartial.total,).toBe(4,);
    expect(lastPartial.data.map((m,) => m.id),).toEqual([pTip,],);
    const overflow = await listMessages(db, { chatId: deepChat, page: 99, pageSize: 2, },);
    expect(overflow.total,).toBe(4,);
    expect(overflow.data,).toEqual([],);
  });

  test("flat listing pages concatenate to the full listing (created_at ties included)", async () => {
    const db: Kysely<DB> = tdb.db;
    const flatChat = randomUUID();
    await insertChats(db, "Flat paging", ownerId, { id: flatChat, type: "direct", mode: "direct", } as never,);
    await insertChatParticipants(db, flatChat, ownerId, { role_in_chat: ChatParticipantRole.Owner, } as never,);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(
        await insertMessages(
          db,
          flatChat,
          ownerId,
          MessageRole.User,
          `flat-${i}`,
          { created_at: "2026-01-01T00:00:00.000Z", } as never,
        ),
      );
    }

    const full = await listMessages(db, { chatId: flatChat, page: 1, pageSize: 10, },);
    expect(full.total,).toBe(5,);
    const concatenated: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const slice = await listMessages(db, { chatId: flatChat, page, pageSize: 2, },);
      expect(slice.total,).toBe(5,);
      concatenated.push(...slice.data.map((m,) => m.id as string),);
    }

    expect(concatenated,).toEqual(full.data.map((m,) => m.id as string),);
    expect(new Set(concatenated,).size,).toBe(5,);
  });
});
