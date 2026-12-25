// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route coverage for GET /api/v1/actors/:actorId/world-items.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertItems,
  insertUsers,
  insertWorldItems,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { actorInventoryRoutes, } from "./actor-inventory";

describe("GET /api/v1/actors/:actorId/world-items", () => {
  let db: Kysely<DB>;
  let owner: string;
  let stranger: string;
  let actorId: string;
  let otherActorId: string;
  let emptyActorId: string;
  let worldId: string;
  let ownedItemId: string;
  let ownedWorldItemId: string;

  function app(userId: string | null,): Elysia {
    return new Elysia({ name: "test-story-items-actor-inventory", },)
      .derive({ as: "scoped", }, () => ({ userId: userId ?? undefined, userRole: userId ? "user" : undefined, }),)
      .use(actorInventoryRoutes({ database: db, }, "/api/v1",),) as unknown as Elysia;
  }

  function list(actor: string, userId: string | null,): Promise<Response> {
    return app(userId,).handle(new Request(`http://localhost/api/v1/actors/${actor}/world-items`,),);
  }

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    owner = uid();
    stranger = uid();
    await insertUsers(db, `owner-${owner}`, "World Item Owner", { id: owner, } as never,);
    await insertUsers(db, `stranger-${stranger}`, "World Item Stranger", { id: stranger, } as never,);

    actorId = uid();
    otherActorId = uid();
    emptyActorId = uid();
    await insertActors(db, "Owned Actor", { id: actorId, user_id: owner, owner_id: owner, } as never,);
    await insertActors(db, "Stranger Actor", { id: otherActorId, user_id: stranger, owner_id: stranger, } as never,);
    await insertActors(db, "Empty Actor", { id: emptyActorId, user_id: owner, owner_id: owner, } as never,);

    worldId = uid();
    await insertWorlds(db, owner, "World Item World", { id: worldId, } as never,);
    ownedItemId = uid();
    await insertItems(db, worldId, "Loot Dagger", "weapon", { id: ownedItemId, value: 12, weight: 1.5, } as never,);
    ownedWorldItemId = uid();
    await insertWorldItems(db, worldId, ownedItemId, {
      id: ownedWorldItemId,
      owner_actor_id: actorId,
      quantity: 3,
    } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("owner lists their owned world items", async () => {
    const res = await list(actorId, owner,);
    expect(res.status,).toBe(200,);
    const body: { worldItemId: string; itemId: string; name: string; quantity: number; value: number }[] = await res
      .json();

    expect(body,).toHaveLength(1,);
    expect(body[0],).toMatchObject({
      worldItemId: ownedWorldItemId,
      itemId: ownedItemId,
      name: "Loot Dagger",
      quantity: 3,
      value: 12,
      weight: 1.5,
    },);
  });

  test("non-owner gets 403", async () => {
    const res = await list(actorId, stranger,);
    expect(res.status,).toBe(403,);
  });

  test("unknown actor gets 404", async () => {
    const res = await list(uid(), owner,);
    expect(res.status,).toBe(404,);
  });

  test("actor with no world items gets 200 and an empty list", async () => {
    const res = await list(emptyActorId, owner,);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toEqual([],);
  });

  test("unauthenticated caller gets 401", async () => {
    const res = await list(actorId, null,);
    expect(res.status,).toBe(401,);
  });
});
