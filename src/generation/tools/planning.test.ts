// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Planning tools — handler tests.
 *
 * Verifies that plan_add / plan_list / plan_advance scope every row to the
 * generating actor's owning user AND the generating chat, and fail closed on
 * missing context or missing owner.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { PlanItemState, } from "../../db/enums-story/plans";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertPlanItems, insertUsers, } from "../../test-utils/insert-helpers";
import { planAddTool, planAdvanceTool, planListTool, } from "./planning";

interface ItemPayload {
  ok: boolean;
  item: {
    id: string;
    owner_id: string;
    chat_id: string | null;
    title: string;
    kind: string;
    state: string;
    parent_id: string | null;
    due_at: string | null;
    priority: number;
  };
}

interface ListPayload {
  ok: boolean;
  items: { title: string }[];
}

function parseItem(content: string,): ItemPayload {
  return JSON.parse(content,) as ItemPayload;
}

describe("planning tools", () => {
  let db: Kysely<DB>;
  const userId = crypto.randomUUID();
  const otherUserId = crypto.randomUUID();
  const actorId = crypto.randomUUID();
  const otherActorId = crypto.randomUUID();
  const chatId = "chat-1";
  const otherChatId = "chat-2";

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    await insertUsers(db, `other-${otherUserId}`, "Other", { id: otherUserId, } as never,);
    await insertActors(db, "Generator", { id: actorId, user_id: userId, owner_id: userId, } as never,);
    await insertActors(db, "OtherActor", { id: otherActorId, user_id: otherUserId, owner_id: otherUserId, } as never,);
    await insertChats(db, "Plan chat", userId, { id: chatId, } as never,);
    await insertChats(db, "Other chat", userId, { id: otherChatId, } as never,);
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  test("plan_add creates a todo step scoped to the generating user and chat", async () => {
    const result = await planAddTool.handler({ title: "Draft intro", }, { db, actorId, chatId, },);
    expect(result.isError,).not.toBe(true,);

    const payload = parseItem(result.content,);
    expect(payload.ok,).toBe(true,);
    expect(payload.item.owner_id,).toBe(userId,);
    expect(payload.item.chat_id,).toBe(chatId,);
    expect(payload.item.state,).toBe(PlanItemState.Todo,);
    expect(payload.item.title,).toBe("Draft intro",);
  });

  test("plan_add honours kind, initial state, dueAt, priority and parentId", async () => {
    const parentResult = await planAddTool.handler({ title: "Parent", }, { db, actorId, chatId, },);
    const parentId = parseItem(parentResult.content,).item.id;

    const result = await planAddTool.handler(
      { title: "Child", kind: "task", state: "doing", parentId, dueAt: "2027-06-01T00:00:00.000Z", priority: 3, },
      { db, actorId, chatId, },
    );

    expect(result.isError,).not.toBe(true,);
    const item = parseItem(result.content,).item;
    expect(item.kind,).toBe("task",);
    expect(item.state,).toBe(PlanItemState.Doing,);
    expect(item.parent_id,).toBe(parentId,);
    expect(item.due_at,).toBe("2027-06-01T00:00:00.000Z",);
    expect(item.priority,).toBe(3,);
  });

  test("plan_add rejects missing title, missing ctx and an actor with no owning user", async () => {
    const noTitle = await planAddTool.handler({}, { db, actorId, chatId, },);
    expect(noTitle.isError,).toBe(true,);

    const noCtx = await planAddTool.handler({ title: "x", }, undefined,);
    expect(noCtx.isError,).toBe(true,);

    const orphanActorId = crypto.randomUUID();
    await insertActors(db, "Orphan", { id: orphanActorId, user_id: null, owner_id: null, } as never,);
    const orphan = await planAddTool.handler({ title: "x", }, { db, actorId: orphanActorId, chatId, },);
    expect(orphan.isError,).toBe(true,);
    expect(await db.selectFrom("plan_items",).select("id",).execute(),).toHaveLength(0,);
  });

  test("plan_add refuses a parent outside the owner+chat scope", async () => {
    const foreignParent = await insertPlanItems(db, otherUserId, "other's", { chat_id: chatId, },);
    const otherChatParent = await insertPlanItems(db, userId, "other chat", { chat_id: otherChatId, },);

    for (const parentId of [foreignParent, otherChatParent,]) {
      const result = await planAddTool.handler({ title: "Child", parentId, }, { db, actorId, chatId, },);
      expect(result.isError,).toBe(true,);
    }
  });

  test("plan_list returns only the current user's items in the current chat", async () => {
    await insertPlanItems(db, userId, "mine", { chat_id: chatId, position: 0, },);
    await insertPlanItems(db, userId, "other chat", { chat_id: otherChatId, position: 0, },);
    await insertPlanItems(db, userId, "global", { chat_id: null, position: 0, },);
    await insertPlanItems(db, otherUserId, "theirs", { chat_id: chatId, position: 0, },);

    const result = await planListTool.handler({}, { db, actorId, chatId, },);
    expect(result.isError,).not.toBe(true,);
    const payload = JSON.parse(result.content,) as ListPayload;
    expect(payload.items.map((i,) => i.title),).toEqual(["mine",],);
  });

  test("plan_advance transitions an owned item and refuses illegal transitions", async () => {
    const added = await planAddTool.handler({ title: "Work", }, { db, actorId, chatId, },);
    const id = parseItem(added.content,).item.id;

    const doing = await planAdvanceTool.handler({ id, state: "doing", }, { db, actorId, chatId, },);
    expect(doing.isError,).not.toBe(true,);
    expect(parseItem(doing.content,).item.state,).toBe(PlanItemState.Doing,);

    const done = await planAdvanceTool.handler({ id, state: "done", }, { db, actorId, chatId, },);
    expect(done.isError,).not.toBe(true,);

    const illegal = await planAdvanceTool.handler({ id, state: "doing", }, { db, actorId, chatId, },);
    expect(illegal.isError,).toBe(true,);
  });

  test("plan_advance refuses items owned by another user or another chat", async () => {
    const foreign = await insertPlanItems(db, otherUserId, "theirs", { chat_id: chatId, },);
    const otherChat = await insertPlanItems(db, userId, "other chat", { chat_id: otherChatId, },);

    const foreignResult = await planAdvanceTool.handler({ id: foreign, state: "doing", }, { db, actorId, chatId, },);
    expect(foreignResult.isError,).toBe(true,);

    const otherChatResult = await planAdvanceTool.handler({ id: otherChat, state: "doing", }, {
      db,
      actorId,
      chatId,
    },);

    expect(otherChatResult.isError,).toBe(true,);

    const row = await db.selectFrom("plan_items",).select("state",).where("id", "=", foreign,)
      .executeTakeFirstOrThrow();

    expect(row.state,).toBe(PlanItemState.Todo,);
  });

  test("plan_advance rejects unknown states and missing context", async () => {
    const added = await planAddTool.handler({ title: "Work", }, { db, actorId, chatId, },);
    const id = parseItem(added.content,).item.id;

    expect((await planAdvanceTool.handler({ id, state: "nope", }, { db, actorId, chatId, },)).isError,).toBe(true,);
    expect((await planAdvanceTool.handler({ id, state: "doing", }, undefined,)).isError,).toBe(true,);
  });
});
