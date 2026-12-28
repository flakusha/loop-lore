// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for story-item handlers (definitions / instances / transfer).
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { seedChatSetupTemplates, } from "../../chat/service";
import { ItemCategory, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorldItems, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { worldsRoutes, } from "../worlds";
import {
  checkWorldOwnership,
  enumOr,
  handleDefinition,
  handleDefinitions,
  handleDeleteDefinition,
  handleInstance,
  handleInstances,
  handleTransfer,
} from "./handlers";

/**
 * @param db
 * @param id
 * @param name
 */
async function seedUser(db: Kysely<DB>, id: string, name: string,): Promise<void> {
  await insertUsers(db, `user-${id}`, name, { id, } as never,);
  await db
    .insertInto("actors",)
    .values({
      id,
      actor_type: "user",
      display_name: name,
      user_id: id,
      owner_id: id,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();
}

describe("story-items handlers coverage", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  const owner = uid();
  const stranger = uid();
  let worldId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    await seedChatSetupTemplates(db,);
    await seedUser(db, owner, "Owner",);
    await seedUser(db, stranger, "Stranger",);
    const worldsApp = new Elysia({ name: "test-story-items-world", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(worldsRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;

    const res = await worldsApp.handle(
      new Request("http://localhost/api/worlds", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Item World", },),
      },),
    );

    expect(res.status,).toBe(201,);
    const created: { id: string } = await res.json();
    worldId = created.id;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("enumOr passes valid values and falls back otherwise", () => {
    expect(enumOr("weapon", Object.values(ItemCategory,), "other",),).toBe("weapon",);
    expect(enumOr("nope", Object.values(ItemCategory,), "other",),).toBe("other",);
    expect(enumOr(42, Object.values(ItemCategory,), "other",),).toBe("other",);
    expect(enumOr(undefined, Object.values(ItemCategory,), "other",),).toBe("other",);
  });

  test("checkWorldOwnership gates on owner, admin, and existence", async () => {
    expect(await checkWorldOwnership(db, worldId, owner, "user",),).toBe(true,);
    expect(await checkWorldOwnership(db, worldId, stranger, "user",),).toBe(false,);
    expect(await checkWorldOwnership(db, worldId, stranger, "admin",),).toBe(true,);
    expect(await checkWorldOwnership(db, uid(), owner, "user",),).toBe(false,);
  });

  test("definitions POST requires a name", async () => {
    const res = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {},);
    expect(res.status,).toBe(400,);
  });

  test("definitions POST creates and GET lists with pagination", async () => {
    const created = await handleDefinitions(
      db,
      "POST",
      worldId,
      owner,
      "user",
      1,
      20,
      undefined,
      { name: "Sword", category: "weapon", rarity: "rare", },
    );

    expect(created.status,).toBe(201,);
    const createdBody: { id: string } = await created.json();
    expect(createdBody.id.length,).toBeGreaterThan(0,);

    const bogusCategory = await handleDefinitions(db, "GET", worldId, owner, "user", 1, 20, "nope",);
    expect(bogusCategory.status,).toBe(200,);

    const listed = await handleDefinitions(db, "GET", worldId, owner, "user", 1, 20, "weapon",);
    expect(listed.status,).toBe(200,);
    const page: { data: { id: string }[]; pagination: { total: number } } = await listed.json();
    expect(page.data.some((d,) => d.id === createdBody.id),).toBe(true,);
  });

  test("definitions POST: a repeated (world, name, category) is 409, not an unhandled throw", async () => {
    const body = { name: "Duplicated", category: "weapon", };
    const first = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, body,);
    expect(first.status,).toBe(201,);

    const repeat = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, body,);
    expect(repeat.status,).toBe(409,);

    const otherCategory = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: "Duplicated",
      category: "armor",
    },);

    expect(otherCategory.status,).toBe(201,);
  });

  test("definitions reject strangers and missing worlds", async () => {
    const deniedGet = await handleDefinitions(db, "GET", worldId, stranger, "user", 1, 20,);
    expect(deniedGet.status,).toBe(404,);
    const deniedPost = await handleDefinitions(db, "POST", worldId, stranger, "user", 1, 20, undefined, {
      name: "X",
    },);

    expect(deniedPost.status,).toBe(404,);
    const missing = await handleDefinitions(db, "GET", uid(), owner, "user", 1, 20,);
    expect(missing.status,).toBe(404,);
  });

  test("definition GET reflects PUT updates", async () => {
    const created = await handleDefinitions(
      db,
      "POST",
      worldId,
      owner,
      "user",
      1,
      20,
      undefined,
      { name: "Shield", },
    );

    const createdBody: { id: string } = await created.json();

    const fetched = await handleDefinition(db, "GET", worldId, createdBody.id, owner, "user",);
    expect(fetched.status,).toBe(200,);
    const fetchedBody: { name: string } = await fetched.json();
    expect(fetchedBody.name,).toBe("Shield",);

    const updated = await handleDefinition(db, "PUT", worldId, createdBody.id, owner, "user", {
      name: "Aegis",
      properties: { defense: 5, },
    },);

    expect(updated.status,).toBe(200,);
    const updatedBody: { name: string } = await updated.json();
    expect(updatedBody.name,).toBe("Aegis",);
  });

  test("definition GET/PUT 404 for strangers, missing items, and missing worlds", async () => {
    const created = await handleDefinitions(
      db,
      "POST",
      worldId,
      owner,
      "user",
      1,
      20,
      undefined,
      { name: "Helm", },
    );

    const createdBody: { id: string } = await created.json();

    const denied = await handleDefinition(db, "GET", worldId, createdBody.id, stranger, "user",);
    expect(denied.status,).toBe(404,);
    const missingItem = await handleDefinition(db, "GET", worldId, uid(), owner, "user",);
    expect(missingItem.status,).toBe(404,);
    const missingWorld = await handleDefinition(db, "GET", uid(), createdBody.id, owner, "user",);
    expect(missingWorld.status,).toBe(404,);
    const deniedPut = await handleDefinition(db, "PUT", worldId, createdBody.id, stranger, "user", {
      name: "Z",
    },);

    expect(deniedPut.status,).toBe(404,);
  });

  test("PUT of a missing definition returns the existing 404 response", async () => {
    const missingId = uid();
    const missingGet = await handleDefinition(db, "GET", worldId, missingId, owner, "user",);
    const missingPut = await handleDefinition(db, "PUT", worldId, missingId, owner, "user", { name: "Ghost", },);

    expect(missingPut.status,).toBe(404,);
    expect(await missingPut.json(),).toEqual(await missingGet.json(),);
  });

  test("delete definition wipes rows; strangers are denied", async () => {
    const created = await handleDefinitions(
      db,
      "POST",
      worldId,
      owner,
      "user",
      1,
      20,
      undefined,
      { name: "Doomed", },
    );

    const createdBody: { id: string } = await created.json();
    const denied = await handleDeleteDefinition(db, worldId, createdBody.id, stranger, "user",);
    expect(denied.status,).toBe(404,);
    const missing = await handleDeleteDefinition(db, worldId, uid(), owner, "user",);
    expect(missing.status,).toBe(404,);
    const deleted = await handleDeleteDefinition(db, worldId, createdBody.id, owner, "user",);
    expect(deleted.status,).toBe(204,);
    const gone = await handleDefinition(db, "GET", worldId, createdBody.id, owner, "user",);
    expect(gone.status,).toBe(404,);
  });

  test("delete of an unknown definition returns 404 and preserves its world_items", async () => {
    const unknownId = uid();
    const instanceId = uid();
    sqlite.run("PRAGMA foreign_keys = OFF",);
    try {
      await insertWorldItems(db, worldId, unknownId, { id: instanceId, } as never,);
    } finally {
      sqlite.run("PRAGMA foreign_keys = ON",);
    }

    const res = await handleDeleteDefinition(db, worldId, unknownId, owner, "user",);
    expect(res.status,).toBe(404,);
    const stillThere = await db.selectFrom("world_items",).select("id",).where("id", "=", instanceId,)
      .executeTakeFirst();

    expect(stillThere?.id,).toBe(instanceId,);
  });

  test("delete rolls back when the dependent world_items delete fails", async () => {
    const created = await handleDefinitions(
      db,
      "POST",
      worldId,
      owner,
      "user",
      1,
      20,
      undefined,
      { name: "Guarded Item", },
    );

    const createdBody: { id: string } = await created.json();
    const instanceId = uid();
    await insertWorldItems(db, worldId, createdBody.id, { id: instanceId, } as never,);
    const trigger = `fail_world_items_delete_${uid().replaceAll("-", "_",)}`;
    sqlite.run(
      `CREATE TRIGGER "${trigger}" BEFORE DELETE ON world_items WHEN OLD.id = '${instanceId}' BEGIN SELECT RAISE(ABORT, 'dependent delete failed'); END`,
    );

    try {
      await expect(handleDeleteDefinition(db, worldId, createdBody.id, owner, "user",),).rejects.toThrow(
        "dependent delete failed",
      );
    } finally {
      sqlite.run(`DROP TRIGGER "${trigger}"`,);
    }

    const definition = await handleDefinition(db, "GET", worldId, createdBody.id, owner, "user",);
    expect(definition.status,).toBe(200,);
    const instance = await db.selectFrom("world_items",).select("id",).where("id", "=", instanceId,).executeTakeFirst();
    expect(instance?.id,).toBe(instanceId,);
  });

  test("delete rolls back the world_items delete when the definition delete fails", async () => {
    const created = await handleDefinitions(
      db,
      "POST",
      worldId,
      owner,
      "user",
      1,
      20,
      undefined,
      { name: "Transactional Item", },
    );

    const createdBody: { id: string } = await created.json();
    const instanceId = uid();
    await insertWorldItems(db, worldId, createdBody.id, { id: instanceId, } as never,);
    const trigger = `fail_definition_delete_${uid().replaceAll("-", "_",)}`;
    sqlite.run(
      `CREATE TRIGGER "${trigger}" BEFORE DELETE ON items WHEN OLD.id = '${createdBody.id}' BEGIN SELECT RAISE(ABORT, 'definition delete failed'); END`,
    );

    try {
      await expect(handleDeleteDefinition(db, worldId, createdBody.id, owner, "user",),).rejects.toThrow(
        "definition delete failed",
      );
    } finally {
      sqlite.run(`DROP TRIGGER "${trigger}"`,);
    }

    const definition = await handleDefinition(db, "GET", worldId, createdBody.id, owner, "user",);
    expect(definition.status,).toBe(200,);
    const instance = await db.selectFrom("world_items",).select("id",).where("id", "=", instanceId,).executeTakeFirst();
    expect(instance?.id,).toBe(instanceId,);
  });

  test("instances list seeded rows; strangers are denied", async () => {
    const created = await handleDefinitions(
      db,
      "POST",
      worldId,
      owner,
      "user",
      1,
      20,
      undefined,
      { name: "Potion", category: "consumable", },
    );

    const createdBody: { id: string } = await created.json();
    const instanceId = uid();
    await insertWorldItems(db, worldId, createdBody.id, { id: instanceId, } as never,);

    const listed = await handleInstances(db, worldId, createdBody.id, owner, "user",);
    expect(listed.status,).toBe(200,);
    const rows: { id: string }[] = await listed.json();
    expect(rows.some((r,) => r.id === instanceId),).toBe(true,);

    const denied = await handleInstances(db, worldId, createdBody.id, stranger, "user",);
    expect(denied.status,).toBe(404,);
  });

  test("transfer and destroy instance round-trip; strangers are denied", async () => {
    const created = await handleDefinitions(
      db,
      "POST",
      worldId,
      owner,
      "user",
      1,
      20,
      undefined,
      { name: "Ring", },
    );

    const createdBody: { id: string } = await created.json();
    const instanceId = uid();
    await insertWorldItems(db, worldId, createdBody.id, { id: instanceId, quantity: 2, } as never,);

    const deniedTransfer = await handleTransfer(db, worldId, instanceId, stranger, "user", {
      quantity: 1,
    },);

    expect(deniedTransfer.status,).toBe(404,);
    const moved = await handleTransfer(db, worldId, instanceId, owner, "user", {
      quantity: 1,
      toActorId: owner,
    },);

    expect(moved.status,).toBe(200,);

    const deniedDestroy = await handleInstance(db, worldId, instanceId, stranger, "user",);
    expect(deniedDestroy.status,).toBe(404,);
    const destroyed = await handleInstance(db, worldId, instanceId, owner, "user",);
    expect(destroyed.status,).toBe(204,);
  });

  test("destroying a nonexistent instance id returns 404", async () => {
    const res = await handleInstance(db, worldId, uid(), owner, "user",);
    expect(res.status,).toBe(404,);
  });

  test("transfer rejects structurally invalid input with 400", async () => {
    const created = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: "Flask",
    },);

    const createdBody: { id: string } = await created.json();
    const instanceId = uid();
    await insertWorldItems(db, worldId, createdBody.id, { id: instanceId, quantity: 5, } as never,);

    const zero = await handleTransfer(db, worldId, instanceId, owner, "user", {
      quantity: 0,
      toActorId: owner,
    },);

    expect(zero.status,).toBe(400,);
    const negative = await handleTransfer(db, worldId, instanceId, owner, "user", {
      quantity: -2,
      toActorId: owner,
    },);

    expect(negative.status,).toBe(400,);
    const fractional = await handleTransfer(db, worldId, instanceId, owner, "user", {
      quantity: 1.5,
      toActorId: owner,
    },);

    expect(fractional.status,).toBe(400,);
    const both = await handleTransfer(db, worldId, instanceId, owner, "user", {
      quantity: 1,
      toLocationId: uid(),
      toActorId: owner,
    },);

    expect(both.status,).toBe(400,);
    const neither = await handleTransfer(db, worldId, instanceId, owner, "user", { quantity: 1, },);
    expect(neither.status,).toBe(400,);

    const stillThere = await db
      .selectFrom("world_items",)
      .where("id", "=", instanceId,)
      .select("quantity",)
      .executeTakeFirst();

    expect(stillThere?.quantity,).toBe(5,);
  });

  test("transfer to a missing or foreign destination returns 404", async () => {
    const created = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: "Map",
    },);

    const createdBody: { id: string } = await created.json();
    const instanceId = uid();
    await insertWorldItems(db, worldId, createdBody.id, { id: instanceId, quantity: 3, } as never,);

    const missingLocation = await handleTransfer(db, worldId, instanceId, owner, "user", {
      quantity: 1,
      toLocationId: uid(),
    },);

    expect(missingLocation.status,).toBe(404,);
    const missingActor = await handleTransfer(db, worldId, instanceId, owner, "user", {
      quantity: 1,
      toActorId: uid(),
    },);

    expect(missingActor.status,).toBe(404,);

    const stillThere = await db
      .selectFrom("world_items",)
      .where("id", "=", instanceId,)
      .select("quantity",)
      .executeTakeFirst();

    expect(stillThere?.quantity,).toBe(3,);
  });

  // Edge cases: oversize/unicode/control chars/invalid category/nested JSON

  test("definitions POST: 100KB name (huge string) succeeds and round-trips", async () => {
    const hugeName = "x".repeat(100_000,);
    const res = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: hugeName,
    },);

    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    const fetched = await handleDefinition(db, "GET", worldId, body.id, owner, "user",);
    const def: { name: string } = await fetched.json();
    expect(def.name.length,).toBe(100_000,);
  });

  test("definitions POST: name with control characters", async () => {
    const weirdName = "Tab\tNewline\nReturn\r";
    const res = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: weirdName,
    },);

    expect(res.status,).toBe(201,);
  });

  test("definitions POST: name with unicode (emoji + CJK)", async () => {
    const unicode = "🗡️ 伝説の剣 ⚔️";
    const res = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: unicode,
    },);

    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    const fetched = await handleDefinition(db, "GET", worldId, body.id, owner, "user",);
    const def: { name: string } = await fetched.json();
    expect(def.name,).toBe(unicode,);
  });

  test("definitions POST: invalid category falls back to 'other'", async () => {
    const res = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: "Mystery",
      category: "definitely-not-valid",
    },);

    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    const fetched = await handleDefinition(db, "GET", worldId, body.id, owner, "user",);
    const def: { category: string } = await fetched.json();
    expect(def.category,).toBe("other",);
  });

  test("definitions POST: deeply nested properties JSON persists round-trip", async () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: "leaf", }, }, }, }, }, }, };
    const res = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: "Nested",
      properties: deep,
    },);

    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    const fetched = await handleDefinition(db, "GET", worldId, body.id, owner, "user",);
    const def: { properties: unknown } = await fetched.json();
    expect(JSON.parse(typeof def.properties === "string" ? def.properties : JSON.stringify(def.properties,),),).toEqual(
      deep,
    );
  });

  test("actor owner who does not own the world still gets 404 from handleInstance/handleTransfer", async () => {
    const created = await handleDefinitions(db, "POST", worldId, owner, "user", 1, 20, undefined, {
      name: "World-Owned Relic",
    },);

    const { id: itemId, } = await created.json() as { id: string };
    const instanceId = uid();
    await insertWorldItems(db, worldId, itemId, { id: instanceId, quantity: 1, owner_actor_id: stranger, } as never,);

    expect((await handleInstance(db, worldId, instanceId, stranger, "user",)).status,).toBe(404,);
    expect(
      (await handleTransfer(db, worldId, instanceId, stranger, "user", {
        quantity: 1,
        toActorId: stranger,
      },)).status,
    ).toBe(404,);

    const stillThere = await db.selectFrom("world_items",).select("id",).where("id", "=", instanceId,)
      .executeTakeFirst();

    expect(stillThere?.id,).toBe(instanceId,);
  });
});
