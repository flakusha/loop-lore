/**
 * Shared Character Service Utils Tests
 *
 * Unit tests for the world-scope helpers shared by the character services.
 */
import { afterAll, beforeAll, describe, expect, it, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { guardNotExists, withExplicitWorldScope, withWorldId, type WorldFilterable, } from "./shared-service-utils";

// RESOURCE CONTRACT (parallel-safe): this block owns its OWN in-memory fixture
// (created in `beforeAll`, destroyed in `afterAll`), so the file passes in any
// order and in parallel with sibling files. No port, no file, no
// `setTestDatabase` override.
describe("withExplicitWorldScope", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeAll(async () => {
    fixture = await createTestDb();
    db = fixture.db;

    // One actor with a balance in three scopes: two worlds and global (NULL).
    for (const worldId of [null, "world-a", "world-b",]) {
      await db
        .insertInto("actor_story_points",)
        .values({ actor_id: "actor-scoped", world_id: worldId, },)
        .execute();
    }
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  const worldIds = async (worldId: string | undefined,): Promise<Array<string | null>> => {
    const rows = await withExplicitWorldScope(
      db.selectFrom("actor_story_points",).select(["world_id",],),
      worldId,
    ).execute();

    return rows.map((row,) => row.world_id);
  };

  it("narrows to the requested world", async () => {
    expect(await worldIds("world-a",),).toEqual(["world-a",],);
    expect(await worldIds("world-b",),).toEqual(["world-b",],);
  });

  it("an omitted world means the GLOBAL (NULL) scope, never every world", async () => {
    // This is the write-safety contract: a mutation with no world must not be
    // able to hit an arbitrary world's row.
    expect(await worldIds(undefined,),).toEqual([null,],);
  });

  it("returns the same builder type it was given, so callers can keep chaining", async () => {
    const row = await withExplicitWorldScope(
      db.selectFrom("actor_story_points",).select(["world_id", "balance",],),
      "world-a",
    ).executeTakeFirst();

    expect(row?.world_id,).toBe("world-a",);
    expect(row?.balance,).toBe(0,);
  });
});

describe("withWorldId", () => {
  interface WhereCall {
    column: string;
    op: "=" | "is";
    value: string | null;
  }

  class StubBuilder implements WorldFilterable<StubBuilder> {
    readonly calls: WhereCall[] = [];

    where(column: string, op: "=", value: string,): StubBuilder;
    where(column: string, op: "is", value: null,): StubBuilder;
    where(column: string, op: "=" | "is", value: string | null,): StubBuilder {
      this.calls.push({ column, op, value, },);
      return this;
    }
  }

  test("adds an equality world filter for an explicit world", () => {
    const qb = new StubBuilder();
    expect(withWorldId(qb, "world-a",),).toBe(qb,);
    expect(qb.calls,).toEqual([{ column: "world_id", op: "=", value: "world-a", },],);
  });

  test("empty, null and undefined worlds are world-agnostic pass-through", () => {
    for (const worldId of ["", undefined, null as unknown as string | undefined,]) {
      const qb = new StubBuilder();
      expect(withWorldId(qb, worldId,),).toBe(qb,);
      expect(qb.calls,).toEqual([],);
    }
  });

  test("honors a custom world column", () => {
    const explicit = new StubBuilder();
    withWorldId(explicit, "world-b", "scope.world_id",);
    expect(explicit.calls,).toEqual([{ column: "scope.world_id", op: "=", value: "world-b", },],);

    const global = new StubBuilder();
    withExplicitWorldScope(global, undefined, "scope.world_id",);
    expect(global.calls,).toEqual([{ column: "scope.world_id", op: "is", value: null, },],);
  });
});

describe("guardNotExists", () => {
  test("throws when an entity already exists", () => {
    expect(() => guardNotExists({ id: "1", }, "Mood", "actor-1:world-a",))
      .toThrow("Mood already exists for actor-1:world-a",);

    expect(() => guardNotExists(1, "Permanent trait", "actor-1",))
      .toThrow("Permanent trait already exists for actor-1",);
  });

  test("is a no-op for falsy values", () => {
    for (const existing of [null, undefined, 0, "", false,]) {
      expect(() => guardNotExists(existing, "Mood", "actor-1",)).not.toThrow();
    }
  });
});
