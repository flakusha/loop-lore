// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM-guidance route tests: the PUT handler patches `gm_config` for the
 * chat-settings-authorized caller and refuses everyone else.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { gmGuidanceRoutes, } from "./gm-guidance";

const BASE = "http://localhost";
const OWNER_ID = randomUUID();
const OUTSIDER_ID = randomUUID();
const CHAT_ID = randomUUID();

let db: Kysely<DB>;

function appAs(userId: string | null,): Elysia {
  return new Elysia({ name: "test-gm-guidance", },)
    .derive(() => ({ userId, userRole: "member", }))
    .use(
      gmGuidanceRoutes({ database: db, config: createConfigSchema().defaults as Config, }, "/api",),
    ) as unknown as Elysia;
}

function put(app: Elysia, body: unknown,): Promise<Response> {
  return (app as unknown as { handle: (r: Request,) => Promise<Response> }).handle(
    new Request(
      `${BASE}/api/chats/${CHAT_ID}/gm-guidance`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(body,),
      },
    ),
  );
}

beforeAll(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, `gm-owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
  await insertUsers(db, `gm-outsider-${OUTSIDER_ID}`, "Outsider", { id: OUTSIDER_ID, } as never,);
  await insertActors(db, "Owner", { id: OWNER_ID, user_id: OWNER_ID, owner_id: OWNER_ID, } as never,);
  await insertActors(db, "Outsider", {
    id: OUTSIDER_ID,
    user_id: OUTSIDER_ID,
    owner_id: OUTSIDER_ID,
  } as never,);

  await insertChats(db, "GM Guidance Chat", OWNER_ID, { id: CHAT_ID, } as never,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("gm-guidance route", () => {
  test("anonymous PUT is refused", async () => {
    const res = await put(appAs(null,), { storyMode: true, },);
    expect(res.status,).toBe(401,);
  });

  test("non-owner PUT is forbidden", async () => {
    const res = await put(appAs(OUTSIDER_ID,), { storyMode: true, },);
    expect(res.status,).toBe(403,);
  });

  test("owner PUT patches gm_config and answers ok", async () => {
    const res = await put(appAs(OWNER_ID,), { storyMode: true, },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, },);

    const row = await db
      .selectFrom("chats",)
      .select("gm_config",)
      .where("id", "=", CHAT_ID,)
      .executeTakeFirst();

    expect(JSON.parse(row?.gm_config ?? "{}",) as { storyMode?: boolean },).toEqual({ storyMode: true, },);
  });
});
