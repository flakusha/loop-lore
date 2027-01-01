// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-world item-generation approval setting (073): defaults to
 * `review_queue`, accepts both enum values on create/update, and rejects
 * unknown values with 422 without writing.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { ItemGenerationApproval, } from "../../db/enums-story/world";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import type { HandleOpts, } from "./types";
import { worldRoutes, } from "./worlds-routes";

const BASE = "http://localhost";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function appWithAuth(db: Kysely<DB>, userId: string | null, userRole: string | null,) {
  return new Elysia({ name: "test-item-approval", },)
    .derive(() => ({ userId, userRole, }))
    .use(worldRoutes({ database: db, config: {} as Config, } as HandleOpts,),);
}

describe("world itemGenerationApproval setting", () => {
  let db: Kysely<DB>;
  let sqlite: Awaited<ReturnType<typeof createTestDb>>["sqlite"];
  let ownerId: string;
  let worldId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    ownerId = uid();
    await insertUsers(db, "approval-owner", "Owner", { id: ownerId, } as never,);
    worldId = uid();
    await insertWorlds(db, ownerId, "Approval Realm", { id: worldId, } as never,);
  },);

  afterAll(async () => {
    await sqlite.close();
  },);

  test("ItemGenerationApproval enum carries exactly the review_queue/auto_approve modes", () => {
    expect(ItemGenerationApproval.ReviewQueue,).toBe("review_queue",);
    expect(ItemGenerationApproval.AutoApprove,).toBe("auto_approve",);
    expect(Object.values(ItemGenerationApproval,),).toHaveLength(2,);
  });

  test("a created world defaults to review_queue", async () => {
    const res = await appWithAuth(db, ownerId, "user",).handle(
      new Request(`${BASE}/api/worlds`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Fresh Realm", },),
      },),
    );

    expect(res.status,).toBe(201,);
    const { id, } = await res.json() as { id: string };
    const row = await db.selectFrom("worlds",).select("item_generation_approval",).where("id", "=", id,)
      .executeTakeFirstOrThrow();

    expect(row.item_generation_approval,).toBe("review_queue",);
  });

  test("create accepts an explicit auto_approve", async () => {
    const res = await appWithAuth(db, ownerId, "user",).handle(
      new Request(`${BASE}/api/worlds`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Auto Realm", itemGenerationApproval: "auto_approve", },),
      },),
    );

    expect(res.status,).toBe(201,);
    const { id, } = await res.json() as { id: string };
    const row = await db.selectFrom("worlds",).select("item_generation_approval",).where("id", "=", id,)
      .executeTakeFirstOrThrow();

    expect(row.item_generation_approval,).toBe("auto_approve",);
  });

  test("update flips the mode", async () => {
    const res = await appWithAuth(db, ownerId, "user",).handle(
      new Request(`${BASE}/api/worlds/${worldId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ itemGenerationApproval: "auto_approve", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const row = await db.selectFrom("worlds",).select("item_generation_approval",).where("id", "=", worldId,)
      .executeTakeFirstOrThrow();

    expect(row.item_generation_approval,).toBe("auto_approve",);
  });

  test("an unknown value is rejected with 422 and not written", async () => {
    const res = await appWithAuth(db, ownerId, "user",).handle(
      new Request(`${BASE}/api/worlds/${worldId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ itemGenerationApproval: "yolo", },),
      },),
    );

    expect(res.status,).toBe(422,);
    const row = await db.selectFrom("worlds",).select("item_generation_approval",).where("id", "=", worldId,)
      .executeTakeFirstOrThrow();

    expect(row.item_generation_approval,).toBe("auto_approve",);
  });
});
