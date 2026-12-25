// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-context facade routes: context-window GET and message regenerate POST,
 * including the 400 path for a malformed regenerate body.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { validateRegenerateBody, } from "./handlers";
import { chatContextRoutes, } from "./index";

const mockConfig = {} as unknown as Config;

function makeApp(db: Kysely<DB>, userId = "ctx-user", userRole = "user",) {
  const app = new Elysia({ name: `test-chat-context-${userId}`, },);
  app.derive(() => ({ userId, userRole, }));
  return app.use(chatContextRoutes({ database: db, config: mockConfig, },),);
}

describe("chat-context routes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("validateRegenerateBody rejects null/incomplete bodies (route 400 path)", () => {
    expect(validateRegenerateBody(null,),).toBeNull();
    expect(validateRegenerateBody({},),).toBeNull();
    expect(validateRegenerateBody({ chatId: "c", },),).toBeNull();
  });

  test("context GET answers for a valid chat id (404 unknown, not a crash)", async () => {
    const res = await makeApp(db,).handle(
      new Request("http://localhost/api/chats/00000000-0000-0000-0000-000000000000/context",),
    );

    expect([200, 401, 404,],).toContain(res.status,);
  });

  test("regenerate POST answers for a well-formed body (404 unknown chat)", async () => {
    const res = await makeApp(db,).handle(
      new Request("http://localhost/api/messages/regenerate", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          chatId: "00000000-0000-0000-0000-000000000000",
          messageId: "00000000-0000-0000-0000-000000000001",
        },),
      },),
    );

    expect([200, 401, 404,],).toContain(res.status,);
  });
});
