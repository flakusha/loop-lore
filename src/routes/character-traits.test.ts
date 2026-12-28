/**
 * Tests for character traits routes — permanent, world, and location trait CRUD.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertLocations, insertUsers, insertWorlds, } from "../test-utils/insert-helpers";
import { characterTraitsRoutes, } from "./character-traits";

const OWNER = "00000000-0000-4000-8000-000000000001";
const OWNER_USER = "00000000-0000-4000-8000-000000000011";
const OTHER = "00000000-0000-4000-8000-000000000002";
const OTHER_USER = "00000000-0000-4000-8000-000000000012";
const WORLD = "00000000-0000-4000-8000-000000000101";
const LOCATION = "00000000-0000-4000-8000-000000000201";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userId?: string, userRole?: string,) {
  return new Elysia({ name: "test-traits", },)
    .derive(() => ({ userId, userRole, }))
    .use(characterTraitsRoutes({ database: db, },),) as unknown as Elysia;
}

describe("characterTraitsRoutes", () => {
  test("exports function", () => {
    expect(typeof characterTraitsRoutes,).toBe("function",);
  });
});

describe("Permanent traits — owner", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    createLogger({ level: "warn", },);
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: OWNER_USER as never, },);
    await insertUsers(db, "other", "Other", { id: OTHER_USER as never, },);
    await insertActors(db, "Owner Actor", { id: OWNER as never, owner_id: OWNER_USER, user_id: OWNER_USER, },);
    await insertActors(db, "Other Actor", { id: OTHER as never, owner_id: OTHER_USER, user_id: OTHER_USER, },);
    await insertWorlds(db, OWNER_USER, "Test World", { id: WORLD as never, },);
    await insertLocations(db, WORLD, "Test Location", { id: LOCATION as never, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("GET traits returns 401 without auth", async () => {
    const app = makeApp(db,);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/traits`,),);
    expect(res.status,).toBe(401,);
  });

  test("GET traits returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/traits`,),);
    expect(res.status,).toBe(404,);
  });

  test("GET traits returns empty array for actor with no traits", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/traits`,),);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toEqual([],);
  });

  test("POST trait creates a permanent trait", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "personality", trait_name: "brave", value: "true", },),
      },),
    );

    expect(res.status,).toBe(201,);
    const { id, } = await res.json() as { id: string };
    expect(id,).toBeDefined();
  });

  test("POST trait returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "personality", trait_name: "wise", value: "true", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("PUT trait updates a permanent trait", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/brave`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ value: "false", },),
      },),
    );

    expect(res.status,).toBe(200,);
  });

  test("PUT trait returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/brave`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ value: "false", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE trait returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/brave`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE trait returns 204 with empty body for owner", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/brave`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(204,);
    expect(await res.text(),).toBe("",);
    const listed = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/traits`,),);
    expect(await listed.json(),).toEqual([],);
  });
});

describe("Permanent traits — admin/solo bypass", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    createLogger({ level: "warn", },);
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: OWNER_USER as never, },);
    await insertActors(db, "Owner Actor", { id: OWNER as never, owner_id: OWNER_USER, user_id: OWNER_USER, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("admin can GET another user's traits", async () => {
    const app = makeApp(db, "admin", "admin",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/traits`,),);
    expect(res.status,).toBe(200,);
  });

  test("solo can GET another user's traits", async () => {
    const app = makeApp(db, "solo", "solo",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/traits`,),);
    expect(res.status,).toBe(200,);
  });

  test("admin can POST trait on another user's actor", async () => {
    const app = makeApp(db, "admin", "admin",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "skill", trait_name: "swordsmanship", value: "expert", },),
      },),
    );

    expect(res.status,).toBe(201,);
  });
});

describe("World traits", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    createLogger({ level: "warn", },);
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: OWNER_USER as never, },);
    await insertActors(db, "Owner Actor", { id: OWNER as never, owner_id: OWNER_USER, user_id: OWNER_USER, },);
    await insertWorlds(db, OWNER_USER, "Test World", { id: WORLD as never, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("GET world traits returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/world/${WORLD}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("POST world trait creates a world trait", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/world/${WORLD}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "reputation", trait_name: "hero", value: "loved", },),
      },),
    );

    expect(res.status,).toBe(201,);
  });

  test("POST world trait returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/world/${WORLD}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "reputation", trait_name: "villain", value: "hated", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE world trait returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/world/${WORLD}/hero`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE world trait returns 204 with empty body for owner", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/world/${WORLD}/hero`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(204,);
    expect(await res.text(),).toBe("",);
    const listed = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/traits/world/${WORLD}`,),);
    expect(await listed.json(),).toEqual([],);
  });

  test("world trait routes return 404 for a nonexistent world without writing", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const missing = "00000000-0000-4000-8000-000000000199";

    const post = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/world/${missing}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "reputation", trait_name: "ghost", value: "none", },),
      },),
    );

    expect(post.status,).toBe(404,);

    const row = await db
      .selectFrom("character_world_traits",)
      .select("id",)
      .where("world_id", "=", missing,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();

    const get = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/world/${missing}`,),
    );

    expect(get.status,).toBe(404,);

    const del = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/world/${missing}/ghost`, { method: "DELETE", },),
    );

    expect(del.status,).toBe(404,);
  });
});

describe("Location traits", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    createLogger({ level: "warn", },);
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: OWNER_USER as never, },);
    await insertActors(db, "Owner Actor", { id: OWNER as never, owner_id: OWNER_USER, user_id: OWNER_USER, },);
    await insertWorlds(db, OWNER_USER, "Test World", { id: WORLD as never, },);
    await insertLocations(db, WORLD, "Test Location", { id: LOCATION as never, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("GET location traits returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/location/${LOCATION}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("POST location trait creates a location trait", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/location/${LOCATION}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "comfort", trait_name: "comfort", value: "high", },),
      },),
    );

    expect(res.status,).toBe(201,);
  });

  test("POST location trait returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/location/${LOCATION}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "safety", trait_name: "danger", value: "low", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE location trait returns 404 for another user's actor", async () => {
    const app = makeApp(db, OTHER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/location/${LOCATION}/comfort`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE location trait returns 204 with empty body for owner", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/location/${LOCATION}/comfort`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(204,);
    expect(await res.text(),).toBe("",);
    const listed = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/traits/location/${LOCATION}`,),);
    expect(await listed.json(),).toEqual([],);
  });

  test("location trait routes return 404 for a nonexistent location without writing", async () => {
    const app = makeApp(db, OWNER_USER, "user",);
    const missing = "00000000-0000-4000-8000-000000000299";

    const post = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/location/${missing}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ trait_category: "comfort", trait_name: "ghost", value: "none", },),
      },),
    );

    expect(post.status,).toBe(404,);

    const row = await db
      .selectFrom("character_location_traits",)
      .select("id",)
      .where("location_id", "=", missing,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();

    const get = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/location/${missing}`,),
    );

    expect(get.status,).toBe(404,);

    const del = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/location/${missing}/ghost`, { method: "DELETE", },),
    );

    expect(del.status,).toBe(404,);
  });
});

describe("Non-empty trait list responses match TraitResponse", () => {
  const TRAIT_ACTOR = "00000000-0000-4000-8000-000000000301";
  const TRAIT_USER = "00000000-0000-4000-8000-000000000311";
  const TRAIT_WORLD = "00000000-0000-4000-8000-000000000321";
  const TRAIT_LOCATION = "00000000-0000-4000-8000-000000000331";
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "trait-owner", "Trait Owner", { id: TRAIT_USER as never, },);
    await insertActors(db, "Trait Actor", {
      id: TRAIT_ACTOR as never,
      owner_id: TRAIT_USER,
      user_id: TRAIT_USER,
    },);

    await insertWorlds(db, TRAIT_USER, "Trait World", { id: TRAIT_WORLD as never, },);
    await insertLocations(db, TRAIT_WORLD, "Trait Location", { id: TRAIT_LOCATION as never, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  /** POST a trait and GET the list back, asserting the declared response shape. */
  async function postThenGet(postUrl: string, getUrl: string, body: unknown,) {
    const app = makeApp(db, TRAIT_USER, "user",);
    const post = await app.handle(
      new Request(`http://localhost${postUrl}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );

    expect(post.status,).toBe(201,);

    const get = await app.handle(new Request(`http://localhost${getUrl}`,),);
    expect(get.status,).toBe(200,);
    return (await get.json()) as { value: unknown; trait_category: string; trait_name: string }[];
  }

  test("permanent traits carry value and trait_category", async () => {
    const rows = await postThenGet(
      `/api/actors/${TRAIT_ACTOR}/traits`,
      `/api/actors/${TRAIT_ACTOR}/traits`,
      { trait_category: "personality", trait_name: "brave", value: "true", },
    );

    expect(rows,).toEqual([expect.objectContaining({
      trait_category: "personality",
      trait_name: "brave",
      value: "true",
    },),],);
  });

  test("world traits carry value and trait_category", async () => {
    const rows = await postThenGet(
      `/api/actors/${TRAIT_ACTOR}/traits/world/${TRAIT_WORLD}`,
      `/api/actors/${TRAIT_ACTOR}/traits/world/${TRAIT_WORLD}`,
      { trait_category: "reputation", trait_name: "hero", value: "loved", },
    );

    expect(rows,).toEqual([expect.objectContaining({
      trait_category: "reputation",
      trait_name: "hero",
      value: "loved",
    },),],);
  });

  test("location traits carry value and default trait_category", async () => {
    const rows = await postThenGet(
      `/api/actors/${TRAIT_ACTOR}/traits/location/${TRAIT_LOCATION}`,
      `/api/actors/${TRAIT_ACTOR}/traits/location/${TRAIT_LOCATION}`,
      { trait_category: "comfort", trait_name: "warmth", value: "high", },
    );

    expect(rows,).toEqual([expect.objectContaining({
      trait_category: "custom",
      trait_name: "warmth",
      value: "high",
    },),],);
  });
});
