// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Recipe-discovery routes: list + record against a real test DB, covering
 * the owner gate, the unknown-recipe 404 and the idempotent success path.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertCraftingRecipes,
  insertItems,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { craftingDiscoveryRoutes, } from "./discoveries";

describe("craftingDiscoveryRoutes", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let sqlite: Database;
  let userId: string;
  let actorId: string;
  let worldId: string;
  let recipeId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    userId = uid();
    await insertUsers(db, `user-${userId}`, "Discoverer", { id: userId, } as never,);
    worldId = uid();
    await insertWorlds(db, userId, "Discovery World", { id: worldId, } as never,);
    actorId = uid();
    await insertActors(db, "Discoverer", { id: actorId, user_id: userId, } as never,);
    const outputItemId = uid();
    await insertItems(db, worldId, "Ingot", "material", { id: outputItemId, } as never,);
    const now = new Date().toISOString();
    recipeId = await insertCraftingRecipes(db, worldId, "Smelt Ingot", "smithing", outputItemId, now, now, {},);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  function makeApp(requesterId = userId,) {
    const app = new Elysia({ name: `test-discoveries-${requesterId}`, },);
    app.derive(() => ({ userId: requesterId, userRole: "user", }));
    return app.use(craftingDiscoveryRoutes({ database: db, },),);
  }

  const listUrl = () => `http://localhost/api/worlds/${worldId}/actors/${actorId}/recipe-discoveries`;

  test("404 for an actor that does not exist", async () => {
    const res = await makeApp().handle(
      new Request(`http://localhost/api/worlds/${worldId}/actors/${uid()}/recipe-discoveries`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("403 for a caller that does not own the actor", async () => {
    const res = await makeApp(uid(),).handle(new Request(listUrl(),),);
    expect(res.status,).toBe(403,);
  });

  test("GET lists discovered recipes (empty to start)", async () => {
    const res = await makeApp().handle(new Request(listUrl(),),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { discoveries: unknown[] };
    expect(Array.isArray(body.discoveries,),).toBe(true,);
  });

  test("POST records a discovery, then repeats idempotently", async () => {
    const post = () =>
      makeApp().handle(
        new Request(listUrl(), {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ recipeId, method: "recipe_book", },),
        },),
      );

    const first = await post();
    expect(first.status,).toBe(200,);
    const firstBody = await first.json() as {
      created: boolean;
      discovery: { recipeId: string; discoveryMethod: string };
    };

    expect(firstBody.created,).toBe(true,);
    expect(firstBody.discovery.recipeId,).toBe(recipeId,);

    const second = await post();
    expect(second.status,).toBe(200,);
    const secondBody = await second.json() as { created: boolean };
    expect(secondBody.created,).toBe(false,);
  });

  test("POST 404 for an unknown recipe", async () => {
    const res = await makeApp().handle(
      new Request(listUrl(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ recipeId: uid(), method: "recipe_book", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });
});
