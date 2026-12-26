/**
 * Tests for permanent trait route status honesty — unknown-trait PUT/DELETE.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../test-utils/insert-helpers";
import { characterTraitsRoutes, } from "./character-traits";

const OWNER = "00000000-0000-4000-8000-000000000001";
const OWNER_USER = "00000000-0000-4000-8000-000000000011";
const OTHER_USER = "00000000-0000-4000-8000-000000000012";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userId: string, userRole = "user",) {
  return new Elysia({ name: "test-traits-permanent", },)
    .derive(() => ({ userId, userRole, }))
    .use(characterTraitsRoutes({ database: db, },),) as unknown as Elysia;
}

/**
 * @param db
 * @param traitName
 */
function traitRows(db: Kysely<DB>, traitName: string,) {
  return db.selectFrom("character_permanent_traits",)
    .selectAll()
    .where("actor_id", "=", OWNER,)
    .where("trait_name", "=", traitName,)
    .execute();
}

/**
 * @param db
 * @param traitName
 * @param value
 */
async function postTrait(db: Kysely<DB>, traitName: string, value: string,) {
  const app = makeApp(db, OWNER_USER,);
  const res = await app.handle(
    new Request(`http://localhost/api/actors/${OWNER}/traits`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify({ trait_category: "personality", trait_name: traitName, value, },),
    },),
  );

  expect(res.status,).toBe(201,);
}

describe("Permanent traits — status honesty", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    createLogger({ level: "warn", },);
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: OWNER_USER as never, },);
    await insertUsers(db, "other", "Other", { id: OTHER_USER as never, },);
    await insertActors(db, "Owner Actor", { id: OWNER as never, owner_id: OWNER_USER, user_id: OWNER_USER, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("owner PUT unknown trait returns 404 and creates no row", async () => {
    const app = makeApp(db, OWNER_USER,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/missing-put`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ value: "nope", },),
      },),
    );

    expect(res.status,).toBe(404,);
    expect(await traitRows(db, "missing-put",),).toEqual([],);
  });

  test("owner DELETE unknown trait returns 404 and deletes nothing", async () => {
    await postTrait(db, "canary", "keep",);
    const app = makeApp(db, OWNER_USER,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/missing-delete`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(404,);
    expect(await traitRows(db, "missing-delete",),).toEqual([],);
    expect(await traitRows(db, "canary",),).toHaveLength(1,);
  });

  test("owner PUT existing trait returns 200 and updates value", async () => {
    await postTrait(db, "brave", "true",);
    const app = makeApp(db, OWNER_USER,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/brave`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ value: "false", },),
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, },);
    const rows = await traitRows(db, "brave",);
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.trait_value,).toBe("false",);
  });

  test("owner DELETE existing trait returns 204 and removes row", async () => {
    await postTrait(db, "temporary", "x",);
    const app = makeApp(db, OWNER_USER,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/temporary`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(204,);
    expect(await traitRows(db, "temporary",),).toEqual([],);
  });

  test("non-owner PUT and DELETE are still denied", async () => {
    await postTrait(db, "guarded", "locked",);
    const app = makeApp(db, OTHER_USER,);
    const putRes = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/guarded`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ value: "hacked", },),
      },),
    );

    const deleteRes = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/traits/guarded`, { method: "DELETE", },),
    );

    expect(putRes.status,).toBe(404,);
    expect(deleteRes.status,).toBe(404,);
    const rows = await traitRows(db, "guarded",);
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.trait_value,).toBe("locked",);
  });
});
