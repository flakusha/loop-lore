/**
 * E2E tests for actor-items routes (Elysia plugin)
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActorItems, insertActors, insertUsers, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { actorItemsRoutes, } from "./actor-items";

/**
 * @param db
 * @param userId
 */
function makeApp(db: Kysely<DB>, userId?: string,) {
  const app = new Elysia({ name: "test-actor-items", },);
  if (userId) {
    app.derive(() => ({ userId, }));
  }

  return app.use(actorItemsRoutes({ database: db, config: {} as never, },),);
}

describe("actorItemsRoutes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "user1", "User One", { id: "user1" as never, },);
    await insertUsers(db, "user2", "User Two", { id: "user2" as never, },);
    await insertActors(db, "User One", {
      id: "user1" as never,
      actor_type: "user" as never,
      user_id: "user1" as never,
    },);

    await insertActors(db, "User Two", {
      id: "user2" as never,
      actor_type: "user" as never,
      user_id: "user2" as never,
    },);
  },);

  afterAll(() => sqlite.close());

  test("exports function", () => {
    expect(typeof actorItemsRoutes,).toBe("function",);
  });

  test("returns Elysia plugin", () => {
    const plugin = actorItemsRoutes({ database: db, config: {} as never, },);
    expect(plugin,).toBeDefined();
  });

  test("list returns 404 for non-owned actor", async () => {
    const res = await makeApp(db, "user1",).handle(
      new Request("http://localhost/api/actors/actor-does-not-exist/items",),
    );

    expect(res.status,).toBe(404,);
  });

  test("create succeeds for owned actor", async () => {
    const res = await makeApp(db, "user1",).handle(
      new Request("http://localhost/api/actors/user1/items", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Sword", quantity: 1, },),
      },),
    );

    const body = await res.json() as { name: string; quantity: number };
    expect(body.name,).toBe("Sword",);
  });

  test("create rejects empty name with 422 (TypeBox minLength)", async () => {
    const res = await makeApp(db, "user1",).handle(
      new Request("http://localhost/api/actors/user1/items", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "", },),
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("list returns items for owner", async () => {
    const res = await makeApp(db, "user1",).handle(
      new Request("http://localhost/api/actors/user1/items",),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: unknown[]; pagination: { total: number } };
    expect(Array.isArray(body.data,),).toBe(true,);
    expect(body.pagination.total,).toBeGreaterThanOrEqual(1,);
  });

  test("list denies access from a different user", async () => {
    const res = await makeApp(db, "user2",).handle(
      new Request("http://localhost/api/actors/user1/items",),
    );

    expect(res.status,).toBe(404,);
  });

  test("create rejects equipped with 400 and does not insert", async () => {
    const res = await makeApp(db, "user1",).handle(
      new Request("http://localhost/api/actors/user1/items", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Cheat Blade", equipped: "equipped", },),
      },),
    );

    expect(res.status,).toBe(400,);
    const rows = await db
      .selectFrom("actor_items",)
      .select("id",)
      .where("actor_id", "=", "user1",)
      .where("name", "=", "Cheat Blade",)
      .execute();

    expect(rows.length,).toBe(0,);
  });

  test("create rejects equipped: null with 400 (key presence counts)", async () => {
    const res = await makeApp(db, "user1",).handle(
      new Request("http://localhost/api/actors/user1/items", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Null Equip", equipped: null, },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("update rejects equipped with 400 and preserves equipped state", async () => {
    const id = await insertActorItems(db, "user1", "Put Cheat", "misc", { quantity: 1, },);
    const res = await makeApp(db, "user1",).handle(
      new Request(`http://localhost/api/actors/user1/items/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ equipped: "equipped", },),
      },),
    );

    expect(res.status,).toBe(400,);
    const row = await db
      .selectFrom("actor_items",)
      .select("equipped",)
      .where("id", "=", id,)
      .executeTakeFirst();

    expect(row?.equipped,).toBe("unequipped",);
  });

  test("create without equipped succeeds with default unequipped", async () => {
    const res = await makeApp(db, "user1",).handle(
      new Request("http://localhost/api/actors/user1/items", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Plain Club", quantity: 1, },),
      },),
    );

    expect(res.status,).toBe(201,);
    const body = await res.json() as { equipped: string };
    expect(body.equipped,).toBe("unequipped",);
  });

  test("update without equipped succeeds", async () => {
    const id = await insertActorItems(db, "user1", "Renamable Rock", "misc", { quantity: 1, },);
    const res = await makeApp(db, "user1",).handle(
      new Request(`http://localhost/api/actors/user1/items/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ description: "updated", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const row = await db
      .selectFrom("actor_items",)
      .select(["description", "equipped",],)
      .where("id", "=", id,)
      .executeTakeFirst();

    expect(row?.description,).toBe("updated",);
    expect(row?.equipped,).toBe("unequipped",);
  });

  test("gameplay equip route still works", async () => {
    const equipActorId = uid();
    await insertActors(db, "Equip Hero", {
      id: equipActorId as never,
      actor_type: "character" as never,
      user_id: "user1",
      owner_id: "user1",
      agent_type: "ai" as never,
      settings: "{}" as never,
    },);

    const id = await insertActorItems(db, equipActorId, "Real Sword", "weapon", { quantity: 1, },);
    const res = await makeApp(db, "user1",).handle(
      new Request(`http://localhost/api/actors/${equipActorId}/items/${id}/equip`, { method: "POST", },),
    );

    expect(res.status,).toBe(200,);
    const row = await db
      .selectFrom("actor_items",)
      .select("equipped",)
      .where("id", "=", id,)
      .executeTakeFirst();

    expect(row?.equipped,).toBe("equipped",);
  });
});
