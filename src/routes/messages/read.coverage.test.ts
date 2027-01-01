// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for message read routes (list / get / variants / select).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { ChatVisibility, MessageContentType, MessageRole, MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { recordRanking, } from "../../models/rankings";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { readRoutes, } from "./read";

const testConfig = {} as unknown as Config;

/**
 * @param app
 * @param id
 * @param variantIndex
 */
function patchVariant(app: Elysia, id: string, variantIndex: number,): Promise<Response> {
  return app.handle(
    new Request(`http://localhost/api/messages/${id}/variant`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify({ variantIndex, },),
    },),
  );
}

/**
 * @param db
 * @param userId
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userId: string | null, userRole: string | null,): Elysia {
  return new Elysia({ name: "test-read-coverage", },)
    .derive({ as: "scoped", }, () => ({ userId, userRole, }),)
    .use(readRoutes({ database: db, config: testConfig, },),) as unknown as Elysia;
}

/**
 * @param db
 * @param id
 * @param name
 */
async function seedUser(db: Kysely<DB>, id: string, name: string,): Promise<void> {
  await insertUsers(db, `user-${id}`, name, { id, } as never,);
  await db
    .insertInto("actors",)
    .values({
      id,
      actor_type: "user",
      display_name: name,
      user_id: id,
      owner_id: id,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();
}

describe("readRoutes coverage", () => {
  let db: Kysely<DB>;
  const owner = uid();
  const stranger = uid();
  let chatId: string;
  let firstMessageId: string;
  let parentId: string;
  let swipeA: string;
  let swipeB: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await seedUser(db, owner, "Owner",);
    await seedUser(db, stranger, "Stranger",);
    chatId = uid();
    await insertChats(db, "Read Chat", owner, { id: chatId, } as never,);
    firstMessageId = uid();
    await insertMessages(db, chatId, owner, MessageRole.User, "hello", {
      id: firstMessageId,
    } as never,);

    parentId = uid();
    await insertMessages(db, chatId, owner, MessageRole.User, "parent", {
      id: parentId,
      swipe_index: 0,
    } as never,);

    swipeA = uid();
    swipeB = uid();
    await insertMessages(db, chatId, owner, MessageRole.Assistant, "swipe one", {
      id: swipeA,
      parent_id: parentId,
      swipe_index: 1,
    } as never,);

    await insertMessages(db, chatId, owner, MessageRole.Assistant, "swipe two", {
      id: swipeB,
      parent_id: parentId,
      swipe_index: 2,
    } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  // Guest-open reads (epic-guest-access Phase 2): unauthenticated callers no
  // longer get a 401 here — read denials are uniform 404s so denied and
  // missing are indistinguishable (same contract as the asset serve paths).
  test("404 across all read endpoints without userId (private chat)", async () => {
    const app = makeApp(db, null, null,);
    const list = await app.handle(new Request(`http://localhost/api/chats/${chatId}/messages`,),);
    expect(list.status,).toBe(404,);
    const get = await app.handle(new Request(`http://localhost/api/messages/${firstMessageId}`,),);
    expect(get.status,).toBe(404,);
    const variants = await app.handle(
      new Request(`http://localhost/api/messages/${swipeA}/variants`,),
    );

    expect(variants.status,).toBe(404,);
    const select = await app.handle(
      new Request(`http://localhost/api/messages/${swipeA}/variant?variantIndex=0`,),
    );

    expect(select.status,).toBe(404,);
  });

  test("list returns paginated messages with content", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/messages`,),);
    expect(res.status,).toBe(200,);
    const parsed = (await res.json()) as {
      data: { id: string; content: string }[];
      pagination: { total: number; page: number; pageSize: number };
    };

    expect(parsed.pagination.total,).toBeGreaterThanOrEqual(4,);
    expect(parsed.data.length,).toBeGreaterThan(0,);
    const first = parsed.data.find((m,) => m.id === firstMessageId);
    expect(first?.content,).toBe("hello",);
  });

  test("list honors pageSize and parentId filter", async () => {
    const app = makeApp(db, owner, "user",);
    const page = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/messages?page=1&pageSize=1`,),
    );

    expect(page.status,).toBe(200,);
    const pageBody = (await page.json()) as { data: unknown[]; pageSize: number };
    expect(pageBody.data,).toHaveLength(1,);
    const filtered = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/messages?parentId=${parentId}`,),
    );

    expect(filtered.status,).toBe(200,);
    const filteredBody = (await filtered.json()) as { data: { id: string }[] };
    const ids = filteredBody.data.map((m,) => m.id);
    expect(ids,).toContain(swipeA,);
    expect(ids,).toContain(swipeB,);
    expect(ids,).not.toContain(firstMessageId,);
  });

  // Regression guard for the encryption-flow e2e flake. listMessages orders by
  // `created_at` ASC, so with more than one page of history the NEWEST message
  // is on the LAST page and is invisible to a page-1 read. A client that reads
  // the wrong end of the list silently asserts against old messages.
  //
  // This is an API-level test on purpose: the bug is in how the paginated
  // response is consumed, not in how the chat view renders. Driving it through
  // a browser would add a 20+ message render burst that trips the rate limiter
  // (429) and tests the limiter instead of the pagination contract.
  test("newest message sits on the last page when history exceeds one page", async () => {
    const pageSize = 10;
    const deepChatId = uid();
    await insertChats(db, "Deep Chat", owner, { id: deepChatId, } as never,);
    const base = Date.now() - 60 * 60_000;
    for (let i = 0; i < 25; i++) {
      await insertMessages(db, deepChatId, owner, MessageRole.User, `deep-${i}`, {
        created_at: new Date(base + i * 1000,).toISOString(),
      } as never,);
    }

    const app = makeApp(db, owner, "user",);
    const page1 = await app.handle(
      new Request(`http://localhost/api/chats/${deepChatId}/messages?page=1&pageSize=${pageSize}`,),
    );

    expect(page1.status,).toBe(200,);
    const first = (await page1.json()) as {
      data: { content: string }[];
      pagination: { total: number; page: number; pageSize: number };
    };

    // `total` is nested under `pagination` (jsonPaginated), NOT top level.
    // Reading `body.total` yields undefined, collapses lastPage to 1, and
    // silently reduces this to a page-1-only read — the exact bug guarded here.
    expect(first.pagination.total,).toBe(25,);
    expect(first.pagination.pageSize,).toBe(pageSize,);
    expect(first.data.length,).toBe(pageSize,);
    const total = first.pagination.total;
    const lastPage = Math.max(1, Math.ceil(total / pageSize,),);
    expect(lastPage,).toBeGreaterThan(1,);

    // The newest message must NOT be reachable from page 1.
    expect(first.data.map((m,) => m.content),).not.toContain("deep-24",);

    const lastRes = await app.handle(
      new Request(`http://localhost/api/chats/${deepChatId}/messages?page=${lastPage}&pageSize=${pageSize}`,),
    );

    expect(lastRes.status,).toBe(200,);
    const last = (await lastRes.json()) as { data: { content: string }[] };
    expect(last.data.map((m,) => m.content),).toContain("deep-24",);
  });

  test("list 404 for missing chat and stranger", async () => {
    const app = makeApp(db, owner, "user",);
    const missing = await app.handle(
      new Request(`http://localhost/api/chats/${uid()}/messages`,),
    );

    expect(missing.status,).toBe(404,);
    const other = makeApp(db, stranger, "user",);
    const denied = await other.handle(
      new Request(`http://localhost/api/chats/${chatId}/messages`,),
    );

    expect(denied.status,).toBe(404,);
  });

  test("get single message by id", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await app.handle(new Request(`http://localhost/api/messages/${firstMessageId}`,),);
    expect(res.status,).toBe(200,);
    const parsed = (await res.json()) as { id: string; content: string };
    expect(parsed.id,).toBe(firstMessageId,);
    expect(parsed.content,).toBe("hello",);
  });

  test("list flattens tool_result metadata into bubble fields", async () => {
    const toolRowId = uid();
    await insertMessages(db, chatId, owner, MessageRole.Assistant, '{"ok":true}', {
      id: toolRowId,
      content_type: MessageContentType.ToolResult,
      metadata: JSON.stringify({ tool_call_id: "tc-9", tool_name: "stub_tool", tool_error: true, },),
    } as never,);

    const app = makeApp(db, owner, "user",);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/messages?page=1&pageSize=50`,),);
    expect(res.status,).toBe(200,);
    const parsed = (await res.json()) as {
      data: { id: string; tool_name: string | null; tool_error: boolean }[];
    };

    const row = parsed.data.find((m,) => m.id === toolRowId);
    expect(row?.tool_name,).toBe("stub_tool",);
    expect(row?.tool_error,).toBe(true,);
    const plain = parsed.data.find((m,) => m.id === firstMessageId);
    expect(plain?.tool_name,).toBeNull();
    expect(plain?.tool_error,).toBe(false,);
  });

  test("get 404 for missing id and stranger", async () => {
    const app = makeApp(db, owner, "user",);
    const missing = await app.handle(new Request(`http://localhost/api/messages/${uid()}`,),);
    expect(missing.status,).toBe(404,);
    const other = makeApp(db, stranger, "user",);
    const denied = await other.handle(
      new Request(`http://localhost/api/messages/${firstMessageId}`,),
    );

    expect(denied.status,).toBe(404,);
  });

  test("variants lists sibling swipes", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await app.handle(new Request(`http://localhost/api/messages/${swipeA}/variants`,),);
    expect(res.status,).toBe(200,);
    const parsed = (await res.json()) as { id: string; content: string }[];
    const ids = parsed.map((m,) => m.id);
    expect(ids,).toContain(swipeA,);
    expect(ids,).toContain(swipeB,);
    expect(parsed.find((m,) => m.id === swipeB)?.content,).toBe("swipe two",);
  });

  test("variants 404 for missing id", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await app.handle(new Request(`http://localhost/api/messages/${uid()}/variants`,),);
    expect(res.status,).toBe(404,);
  });

  test("select variant returns the indexed sibling", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/messages/${swipeA}/variant?variantIndex=1`,),
    );

    expect(res.status,).toBe(200,);
    const parsed = (await res.json()) as { id: string };
    expect(parsed.id,).toBe(swipeB,);
  });

  test("select variant 400 for out-of-range index", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/messages/${swipeA}/variant?variantIndex=99`,),
    );

    expect(res.status,).toBe(400,);
  });

  test("select variant 404 for missing id", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/messages/${uid()}/variant?variantIndex=0`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("patch variant persists selection on the parent row", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await patchVariant(app, swipeA, 1,);
    expect(res.status,).toBe(200,);
    expect(((await res.json()) as { id: string }).id,).toBe(swipeB,);
    const parent = await db.selectFrom("messages",).select("selected_swipe_index",).where("id", "=", parentId,)
      .executeTakeFirst();

    expect(parent?.selected_swipe_index,).toBe(1,);
  });

  test("patch variant 400 for out-of-range index leaves selection unchanged", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await patchVariant(app, swipeA, 99,);
    expect(res.status,).toBe(400,);
    const parent = await db.selectFrom("messages",).select("selected_swipe_index",).where("id", "=", parentId,)
      .executeTakeFirst();

    expect(parent?.selected_swipe_index,).toBe(1,);
  });

  test("patch variant 404 for a stranger and does not write", async () => {
    const app = makeApp(db, stranger, "user",);
    const res = await patchVariant(app, swipeA, 0,);
    expect(res.status,).toBe(404,);
    const parent = await db.selectFrom("messages",).select("selected_swipe_index",).where("id", "=", parentId,)
      .executeTakeFirst();

    expect(parent?.selected_swipe_index,).toBe(1,);
  });

  // BUG-get-messages-id-variants-toctou: singular selector must re-authorize
  // the parent's CURRENT chat, same as the /variants list endpoint.
  test("variant endpoints deny when parent was moved to an unreadable chat", async () => {
    const ownChat = uid();
    const foreignChat = uid();
    await insertChats(db, "Own Chat", owner, { id: ownChat, } as never,);
    await insertChats(db, "Foreign Chat", stranger, { id: foreignChat, visibility: "private", } as never,);

    const p = uid();
    // Parent authored by stranger so the caller (owner) cannot pass the
    // author shortcut when the parent is re-authorized after the move.
    await insertMessages(db, ownChat, stranger, MessageRole.User, "parent", { id: p, swipe_index: 0, } as never,);
    const sA = uid();
    const sB = uid();
    await insertMessages(
      db,
      ownChat,
      owner,
      MessageRole.Assistant,
      "a",
      { id: sA, parent_id: p, swipe_index: 1, } as never,
    );

    await insertMessages(
      db,
      ownChat,
      owner,
      MessageRole.Assistant,
      "b",
      { id: sB, parent_id: p, swipe_index: 2, } as never,
    );

    const app = makeApp(db, owner, "user",);
    expect((await app.handle(new Request(`http://localhost/api/messages/${sA}/variants`,),)).status,).toBe(200,);
    expect((await app.handle(new Request(`http://localhost/api/messages/${sA}/variant?variantIndex=0`,),)).status,)
      .toBe(200,);

    // Move parent to a chat the caller cannot read.
    await db.updateTable("messages",).set({ chat_id: foreignChat, },).where("id", "=", p,).execute();

    const list = await app.handle(new Request(`http://localhost/api/messages/${sA}/variants`,),);
    expect(list.status,).toBe(404,);
    const single = await app.handle(new Request(`http://localhost/api/messages/${sA}/variant?variantIndex=0`,),);
    expect(single.status,).toBe(404,);
  });

  test("assistant messages carry the board ranking rendered in the bubble badge", async () => {
    const rankedModel = uid();
    await recordRanking(db, {
      scope: "global",
      scopeKey: "",
      subjectKey: `hf:org/${rankedModel}`,
      metric: "quality_score",
      value: 42.5,
      unit: "score",
      basis: "imported",
      source: "ugi",
      observedAt: "2025-09-06T00:00:00.000Z",
    },);

    const rankedId = uid();
    await insertMessages(db, chatId, owner, MessageRole.Assistant, "ranked", {
      id: rankedId,
      model_id: rankedModel,
      provider: "test",
    } as never,);

    const app = makeApp(db, owner, "user",);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/messages`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      data: { id: string; globalScore?: { value: number; source: string } | null }[];
    };

    expect(body.data.find((m,) => m.id === rankedId)?.globalScore,).toMatchObject({
      value: 42.5,
      source: "ugi",
    },);
  });
});

/**
 * BUG-moderator-hidden-message: public-chat direct/variant reads must not
 * surface moderator-hidden rows, while owner/admin/author keep direct access.
 */
describe("readRoutes hidden-message visibility", () => {
  let db: Kysely<DB>;
  const owner = uid();
  const author = uid();
  const stranger = uid();
  let chatId: string;
  let hiddenId: string;
  let parentId: string;
  let swipeA: string;
  let swipeB: string;
  let hiddenSwipe: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    for (const [id, name,] of [[owner, "Owner",], [author, "Author",], [stranger, "Stranger",],] as const) {
      await seedUser(db, id, name,);
    }

    chatId = uid();
    await insertChats(db, "Public Read Chat", owner, { id: chatId, visibility: ChatVisibility.Public, } as never,);

    hiddenId = uid();
    await insertMessages(db, chatId, author, MessageRole.Assistant, "moderator-hidden", {
      id: hiddenId,
      visibility: MessageVisibility.HiddenByModerator,
    } as never,);

    parentId = uid();
    await insertMessages(db, chatId, author, MessageRole.User, "parent", {
      id: parentId,
      swipe_index: 0,
    } as never,);

    swipeA = uid();
    swipeB = uid();
    hiddenSwipe = uid();
    await insertMessages(db, chatId, author, MessageRole.Assistant, "swipe one", {
      id: swipeA,
      parent_id: parentId,
      swipe_index: 1,
    } as never,);

    await insertMessages(db, chatId, author, MessageRole.Assistant, "swipe two", {
      id: swipeB,
      parent_id: parentId,
      swipe_index: 2,
    } as never,);

    await insertMessages(db, chatId, author, MessageRole.Assistant, "hidden swipe", {
      id: hiddenSwipe,
      parent_id: parentId,
      swipe_index: 3,
      visibility: MessageVisibility.HiddenByModerator,
    } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("hidden message by id is 404 for a stranger and the author but readable by owner/admin", async () => {
    const denied = await makeApp(db, stranger, "user",).handle(
      new Request(`http://localhost/api/messages/${hiddenId}`,),
    );

    expect(denied.status,).toBe(404,);
    expect(await denied.text(),).not.toContain("moderator-hidden",);

    // CH-10: a hidden row is not readable by its own author either.
    const authorDenied = await makeApp(db, author, "user",).handle(
      new Request(`http://localhost/api/messages/${hiddenId}`,),
    );

    expect(authorDenied.status,).toBe(404,);
    expect(await authorDenied.text(),).not.toContain("moderator-hidden",);

    for (const [id, role,] of [[owner, "user",], [stranger, "admin",],] as const) {
      const res = await makeApp(db, id, role,).handle(
        new Request(`http://localhost/api/messages/${hiddenId}`,),
      );

      expect(res.status,).toBe(200,);
      expect(((await res.json()) as { id: string }).id,).toBe(hiddenId,);
    }
  });

  test("visible messages stay readable by strangers in a public chat", async () => {
    const res = await makeApp(db, stranger, "user",).handle(
      new Request(`http://localhost/api/messages/${parentId}`,),
    );

    expect(res.status,).toBe(200,);
  });

  test("variants endpoint omits hidden siblings", async () => {
    const res = await makeApp(db, stranger, "user",).handle(
      new Request(`http://localhost/api/messages/${swipeA}/variants`,),
    );

    expect(res.status,).toBe(200,);
    const ids = ((await res.json()) as { id: string }[]).map((m,) => m.id);
    expect(ids,).toContain(swipeA,);
    expect(ids,).toContain(swipeB,);
    expect(ids,).not.toContain(hiddenSwipe,);
  });

  test("variant select cannot reach a hidden sibling", async () => {
    const app = makeApp(db, stranger, "user",);
    const hidden = await app.handle(
      new Request(`http://localhost/api/messages/${swipeA}/variant?variantIndex=2`,),
    );

    expect(hidden.status,).toBe(400,);
    const visible = await app.handle(
      new Request(`http://localhost/api/messages/${swipeA}/variant?variantIndex=0`,),
    );

    expect(visible.status,).toBe(200,);
    expect(((await visible.json()) as { id: string }).id,).toBe(swipeA,);
  });

  test("patch variant cannot select a hidden sibling", async () => {
    const app = makeApp(db, stranger, "user",);
    const res = await patchVariant(app, swipeA, 2,);
    expect(res.status,).toBe(400,);
    const parent = await db.selectFrom("messages",).select("selected_swipe_index",).where("id", "=", parentId,)
      .executeTakeFirst();

    expect(parent?.selected_swipe_index ?? null,).toBeNull();
  });

  test("direct read of a hidden variant id is 404 for a stranger", async () => {
    const res = await makeApp(db, stranger, "user",).handle(
      new Request(`http://localhost/api/messages/${hiddenSwipe}/variants`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("spoilerFree query is optional boolean on read routes", async () => {
    const app = makeApp(db, owner, "user",);
    const listOff = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/messages`,),
    );

    const listOn = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/messages?spoilerFree=true`,),
    );

    expect(listOff.status,).toBe(200,);
    expect(listOn.status,).toBe(200,);
    expect(await listOn.clone().json(),).toEqual(await listOff.json(),);

    const listInvalid = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/messages?spoilerFree=1`,),
    );

    expect(listInvalid.status,).toBe(422,);

    const detailOn = await app.handle(
      new Request(`http://localhost/api/messages/${parentId}?spoilerFree=true`,),
    );

    expect(detailOn.status,).toBe(200,);
    const detailInvalid = await app.handle(
      new Request(`http://localhost/api/messages/${parentId}?spoilerFree=1`,),
    );

    expect(detailInvalid.status,).toBe(422,);

    const variantInvalid = await app.handle(
      new Request(`http://localhost/api/messages/${swipeA}/variant?variantIndex=0&spoilerFree=1`,),
    );

    expect(variantInvalid.status,).toBe(422,);
  });
});
