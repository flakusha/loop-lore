// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Batch chat route tests: archive/delete/export scope to chats the caller
 * owns, answer 404 when nothing matched, and refuse anonymous callers.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { batchRoutes, } from "./batch";

const BASE = "http://localhost";
const OWNER_ID = randomUUID();
const OTHER_ID = randomUUID();
const OWNER_ACTOR_ID = randomUUID();
const OTHER_ACTOR_ID = randomUUID();
const OWNED_CHAT = randomUUID();
const EXPORT_CHAT = randomUUID();
const DELETE_CHAT = randomUUID();
const FOREIGN_CHAT = randomUUID();

let db: Kysely<DB>;

function appAs(userId: string | null,): Elysia {
  return new Elysia({ name: "test-chats-batch", },)
    .derive(() => ({ userId, userRole: "member", }))
    .use(
      batchRoutes({ database: db, config: createConfigSchema().defaults as Config, }, "/api",),
    ) as unknown as Elysia;
}

function post(app: Elysia, action: string, ids: string[],): Promise<Response> {
  return (app as unknown as { handle: (r: Request,) => Promise<Response> }).handle(
    new Request(
      `${BASE}/api/chats/batch/${action}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ ids, },),
      },
    ),
  );
}

beforeAll(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, `batch-owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
  await insertUsers(db, `batch-other-${OTHER_ID}`, "Other", { id: OTHER_ID, } as never,);
  await insertActors(db, "Owner Actor", { id: OWNER_ACTOR_ID, user_id: OWNER_ID, owner_id: OWNER_ID, } as never,);
  await insertActors(db, "Other Actor", { id: OTHER_ACTOR_ID, user_id: OTHER_ID, owner_id: OTHER_ID, } as never,);

  await insertChats(db, "Owned", OWNER_ID, { id: OWNED_CHAT, } as never,);
  await insertChats(db, "Export", OWNER_ID, { id: EXPORT_CHAT, } as never,);
  await insertChats(db, "Delete", OWNER_ID, { id: DELETE_CHAT, } as never,);
  await insertChats(db, "Foreign", OTHER_ID, { id: FOREIGN_CHAT, } as never,);

  await insertChatParticipants(db, EXPORT_CHAT, OWNER_ACTOR_ID, {},);
  await insertMessages(db, EXPORT_CHAT, OWNER_ACTOR_ID, MessageRole.User, "export me", {},);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("batch chat routes", () => {
  test("anonymous archive is refused", async () => {
    const res = await post(appAs(null,), "archive", [OWNED_CHAT,],);
    expect(res.status,).toBe(401,);
  });

  test("owner archive answers the archived count", async () => {
    const res = await post(appAs(OWNER_ID,), "archive", [OWNED_CHAT,],);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, archived: 1, },);
  });

  test("archive of a foreign chat answers 404", async () => {
    const res = await post(appAs(OWNER_ID,), "archive", [FOREIGN_CHAT,],);
    expect(res.status,).toBe(404,);
  });

  test("owner export streams the owned chat as an attachment", async () => {
    const res = await post(appAs(OWNER_ID,), "export", [EXPORT_CHAT,],);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-disposition",),).toContain("chats-export.json",);

    const body = await res.json() as { chat: { id: string } }[];
    expect(body.map((row,) => row.chat.id),).toContain(EXPORT_CHAT,);
  });

  test("export of a foreign chat answers 404", async () => {
    const res = await post(appAs(OWNER_ID,), "export", [FOREIGN_CHAT,],);
    expect(res.status,).toBe(404,);
  });

  test("owner delete removes the chat; a repeat answers 404", async () => {
    const first = await post(appAs(OWNER_ID,), "delete", [DELETE_CHAT,],);
    expect(first.status,).toBe(200,);
    expect(await first.json(),).toMatchObject({ ok: true, deleted: 1, },);

    const second = await post(appAs(OWNER_ID,), "delete", [DELETE_CHAT,],);
    expect(second.status,).toBe(404,);
  });
});
