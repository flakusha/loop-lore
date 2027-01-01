// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { resubmitRoutes, } from "./resubmit";

const testConfig = {
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
} as unknown as Config;

function makeApp(db: Kysely<DB>, userId: string | null, userRole: string | null,): Elysia {
  return new Elysia({ name: `test-resubmit-${uid()}`, },)
    .derive({ as: "scoped", }, () => ({ userId, userRole, }),)
    .use(resubmitRoutes({ database: db, config: testConfig, },),) as unknown as Elysia;
}

async function seedUser(db: Kysely<DB>, id: string, name: string,): Promise<void> {
  await insertUsers(db, `user-${id}`, name, { id, } as never,);
  await insertActors(db, name, {
    id,
    actor_type: "user",
    user_id: id,
    owner_id: id,
    agent_type: "none",
    settings: "{}",
    row_version: 0,
    visibility: "private",
  } as never,);
}

function postResubmit(app: Elysia, chatId: string, messageId: string, body: unknown,): Promise<Response> {
  return app.handle(
    new Request(`http://localhost/api/chats/${chatId}/messages/${messageId}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  ) as Promise<Response>;
}

describe("resubmitRoutes", () => {
  let db: Kysely<DB>;
  const owner = uid();
  const stranger = uid();
  let chatId: string;
  let sourceId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await seedUser(db, owner, "Owner",);
    await seedUser(db, stranger, "Stranger",);
    chatId = uid();
    await insertChats(db, "Resubmit Chat", owner, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, owner, {},);
    sourceId = uid();
    await insertMessages(db, chatId, owner, "user", "original", { id: sourceId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("401 without userId", async () => {
    const res = await postResubmit(makeApp(db, null, null,), chatId, sourceId, { content: "x", },);
    expect(res.status,).toBe(401,);
  });

  test("400 blank content", async () => {
    const res = await postResubmit(makeApp(db, owner, "user",), chatId, sourceId, { content: "   ", },);
    expect(res.status,).toBe(400,);
  });

  test("403 non-author and 404 foreign chat both reject", async () => {
    const denied = await postResubmit(makeApp(db, stranger, "user",), chatId, sourceId, { content: "x", },);
    expect(denied.status,).toBe(403,);
    const foreign = await postResubmit(makeApp(db, owner, "user",), chatId, uid(), { content: "x", },);
    expect(foreign.status,).toBe(404,);
  });

  test("201 persists a new branch row with edited content", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await postResubmit(app, chatId, sourceId, { content: " edited text ", },);
    expect(res.status,).toBe(201,);
    const parsed = (await res.json()) as { id: string; parentMessageId: string };
    expect(parsed.parentMessageId,).toBe(sourceId,);
    const row = await db
      .selectFrom("messages",)
      .select(["chat_id", "parent_id", "actor_id", "role", "content", "content_plaintext", "status",],)
      .where("id", "=", parsed.id,)
      .executeTakeFirst();

    expect(row?.chat_id,).toBe(chatId,);
    expect(row?.parent_id,).toBe(sourceId,);
    expect(row?.actor_id,).toBe(owner,);
    expect(row?.role,).toBe("user",);
    expect(row?.content,).toBe("edited text",);
    expect(row?.content_plaintext,).toBe("edited text",);
    expect(row?.status,).toBe("sending",);
    const original = await db.selectFrom("messages",).select("content",).where("id", "=", sourceId,).executeTakeFirst();
    expect(original?.content,).toBe("original",);
  });
});
