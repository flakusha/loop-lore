// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `consumeInventoryUnit` tests: decrement, last-unit delete, and the
 * missing/consumed error branches.
 *
 * Resource contract: one shared in-memory SQLite DB for the file (rows are
 * uniquely named per test, so order never matters); no fs paths, no ports.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema.js";
import { createLogger, } from "../../../logger/index.js";
import { createTestDb, } from "../../../test-utils/create-test-db.js";
import { insertActorItems, insertActors, insertUsers, } from "../../../test-utils/insert-helpers.js";
import { uid, } from "../../../utils.js";
import { consumeInventoryUnit, } from "./items.js";

createLogger({ level: "error", },);

let db: Kysely<DB>;
let actorId: string;

beforeAll(async () => {
  ({ db, } = await createTestDb());

  const userId = uid();
  await insertUsers(
    db,
    `user-${userId}`,
    "Test User",
    { id: userId, role: "solo", status: "active", settings: "{}", } as never,
  );

  actorId = uid();
  await insertActors(
    db,
    "Utgard",
    {
      id: actorId,
      actor_type: "character",
      user_id: userId,
      owner_id: userId,
      agent_type: "ai",
      settings: "{}",
    } as never,
  );
},);

afterAll(async () => {
  await db.destroy();
},);

const deps = () => ({ database: db, });

describe("consumeInventoryUnit", () => {
  test("decrements a stacked row and returns the remainder", async () => {
    const itemId = await insertActorItems(db, actorId, `Potion-${uid()}`, "consumable", { quantity: 3, },);
    await expect(consumeInventoryUnit(deps(), itemId,),).resolves.toBe(2,);
    const row = await db
      .selectFrom("actor_items",)
      .select("quantity",)
      .where("id", "=", itemId,)
      .executeTakeFirst();

    expect(row?.quantity,).toBe(2,);
  });

  test("deletes the row and returns 0 for the last unit", async () => {
    const itemId = await insertActorItems(db, actorId, `Potion-${uid()}`, "consumable", { quantity: 1, },);
    await expect(consumeInventoryUnit(deps(), itemId,),).resolves.toBe(0,);
    const row = await db
      .selectFrom("actor_items",)
      .select("id",)
      .where("id", "=", itemId,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  test("throws for a missing item", async () => {
    await expect(consumeInventoryUnit(deps(), uid(),),).rejects.toThrow("no longer in inventory",);
  });
});
