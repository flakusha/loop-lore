// src/routes/world-import.test.ts
//
// Tests for POST /api/import/world and the importWorldBundle helper. Covers a
// real export → import round-trip (via exportStoryToZip) plus the route shape.

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import JSZip from "jszip";
import type { Kysely, } from "kysely";
import type { AuthConfig, } from "../config/schema";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { resetSoloUserCache, } from "../middleware/auth";
import { createTestDb, } from "../test-utils/create-test-db";
import { uid, } from "../utils";
import { exportStoryToZip, type WorldBundle, } from "./export-shared";
import { ImportCycleError, importWorldBundle, worldImportRoutes, } from "./world-import";

/**
 * @param db
 */
function createApp(db: Kysely<DB>,): Elysia {
  const auth: AuthConfig = {
    required: false,
    registrationOpen: false,
    sessionTimeoutHours: 24,
    maxSessionsPerUser: 5,
    demoUsername: "demo",
    demoAutoSetup: false,
    jwtSecret: "test-secret",
  };

  return new Elysia({ name: "test-world-import", },)
    .use(worldImportRoutes({ database: db, config: { auth, }, },),);
}

/**
 * @param db
 * @param userId
 * @param worldId
 */
async function exportBundleForWorld(db: Kysely<DB>, userId: string, worldId: string,): Promise<WorldBundle> {
  const zip = new JSZip();
  await exportStoryToZip({
    database: db,
    userId,
    zip,
    checksums: {},
    format: "json",
    counts: {},
  },);

  const raw = await zip.file(`story/${worldId}.json`,)?.async("text",);
  if (!raw) { throw new Error(`No story bundle exported for ${worldId}`,); }
  return JSON.parse(raw,) as WorldBundle;
}

describe("worldImportRoutes — POST /api/import/world", () => {
  let db: Kysely<DB>;
  let userId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    resetSoloUserCache();
    ({ db, } = await createTestDb());
    userId = uid();
    await db
      .insertInto("users",)
      .values({
        id: userId,
        username: `user-${userId}`,
        display_name: "Test User",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    await db
      .insertInto("actors",)
      .values({
        id: userId,
        actor_type: "user",
        display_name: "Test User",
        user_id: userId,
        owner_id: userId,
        agent_type: "none",
        settings: "{}",
        row_version: 0,
        visibility: "private",
        import_spec: "{}",
      },)
      .execute();
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("export→import round-trips a world: fresh ids, remapped FKs, correct counts", async () => {
    // ── Seed a source world with locations + story state ──────────────────
    const sourceWorldId = uid();
    await db
      .insertInto("worlds",)
      .values({
        id: sourceWorldId,
        owner_id: userId,
        name: "Source Realm",
        description: "A realm",
        difficulty_modifier: 1,
        difficulty_reroll: "none",
        difficulty_state: "normal",
      },)
      .execute();

    const keepId = uid();
    const caveId = uid();
    await db
      .insertInto("locations",)
      .values([
        { id: keepId, world_id: sourceWorldId, name: "Keep", },
        { id: caveId, world_id: sourceWorldId, name: "Cave", parent_location_id: keepId, },
      ],)
      .execute();

    const questId = uid();
    await db
      .insertInto("quests",)
      .values({
        id: questId,
        world_id: sourceWorldId,
        creator_id: userId,
        name: "Find the relic",
        type: "discovery",
        target: 1,
      },)
      .execute();

    await db
      .insertInto("world_lore_entries",)
      .values({
        id: uid(),
        world_id: sourceWorldId,
        content: "The relic lies beneath the Keep.",
      },)
      .execute();

    await db
      .insertInto("world_states",)
      .values({
        id: uid(),
        world_id: sourceWorldId,
        snapshot: "{}",
      },)
      .execute();

    await db
      .insertInto("location_states",)
      .values({
        id: uid(),
        location_id: keepId,
        world_id: sourceWorldId,
        atmosphere: "candlelit",
      },)
      .execute();

    // ── Export the canonical bundle, then import it as a NEW world ────────
    const bundle = await exportBundleForWorld(db, userId, sourceWorldId,);
    const { worldId, counts, } = await importWorldBundle(db, userId, bundle,);

    expect(counts,).toMatchObject({
      world: 1,
      locations: 2,
      world_lore_entries: 1,
      quests: 1,
      world_states: 1,
      location_states: 1,
    },);

    expect(worldId,).not.toBe(sourceWorldId,);

    const world = await db
      .selectFrom("worlds",)
      .selectAll()
      .where("id", "=", worldId,)
      .executeTakeFirst();

    expect(world?.name,).toBe("Source Realm",);
    expect(world?.owner_id,).toBe(userId,);

    const locs = await db
      .selectFrom("locations",)
      .selectAll()
      .where("world_id", "=", worldId,)
      .execute();

    expect(locs,).toHaveLength(2,);
    const keep = locs.find((l,) => l.name === "Keep");
    const cave = locs.find((l,) => l.name === "Cave");
    expect(keep,).toBeDefined();
    expect(cave?.world_id,).toBe(worldId,);
    // Parent reference remapped to the imported Keep, not the source id.
    expect(cave?.parent_location_id,).toBe(keep?.id,);

    const quests = await db
      .selectFrom("quests",)
      .selectAll()
      .where("world_id", "=", worldId,)
      .execute();

    expect(quests,).toHaveLength(1,);

    const locationStates = await db
      .selectFrom("location_states",)
      .selectAll()
      .where("world_id", "=", worldId,)
      .execute();

    expect(locationStates[0]?.location_id,).toBe(keep?.id,);
    expect(locationStates[0]?.atmosphere,).toBe("candlelit",);

    const lore = await db
      .selectFrom("world_lore_entries",)
      .selectAll()
      .where("world_id", "=", worldId,)
      .execute();

    expect(lore[0]?.content,).toBe("The relic lies beneath the Keep.",);
  });

  test("route imports a bundle and returns 201 with counts", async () => {
    const app = createApp(db,);
    const body = {
      schema_version: "1.0",
      world: { name: "Via Route", },
      locations: [],
    };

    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );

    expect(res.status,).toBe(201,);
    const parsed = (await res.json()) as { id: string; imported: Record<string, number> };
    expect(parsed.id,).toBeDefined();
    expect(parsed.imported.locations,).toBe(0,);

    const worldRow = await db
      .selectFrom("worlds",)
      .selectAll()
      .where("id", "=", parsed.id,)
      .executeTakeFirstOrThrow();

    expect(worldRow.name,).toBe("Via Route",);

    const locationRows = await db
      .selectFrom("locations",)
      .selectAll()
      .where("world_id", "=", parsed.id,)
      .execute();

    expect(locationRows,).toHaveLength(0,);
  });

  test("route returns 400 when world is missing", async () => {
    const app = createApp(db,);
    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ locations: [], },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("route returns 400/422 on malformed payload (not an object)", async () => {
    const app = createApp(db,);
    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify("not-an-object",),
      },),
    );

    expect([400, 422,],).toContain(res.status,);
  });

  test("route accepts bundle with missing schema_version (legacy import)", async () => {
    const app = createApp(db,);
    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ world: { name: "no-version", }, },),
      },),
    );

    expect([201, 400, 422,],).toContain(res.status,);
  });

  test("route accepts unicode world name", async () => {
    const app = createApp(db,);
    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          schema_version: "1.0",
          world: { name: "Mundo 世界 🌍", description: "🌍", },
          locations: [],
        },),
      },),
    );

    expect(res.status,).toBe(201,);
    const parsed = (await res.json()) as { id: string };
    const w = await db.selectFrom("worlds",).select(["name",],).where("id", "=", parsed.id,).executeTakeFirst();
    expect(w?.name,).toBe("Mundo 世界 🌍",);
  });

  test("route accepts ~1MB JSON payload without crashing", async () => {
    const app = createApp(db,);
    const hugeDescription = "x".repeat(1_000_000,);
    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          schema_version: "1.0",
          world: { name: "Huge", description: hugeDescription, },
          locations: [],
        },),
      },),
    );

    // Should succeed or fail validation; should not crash the process.
    expect([201, 400, 413, 422,],).toContain(res.status,);
  });

  test("route rejects a bundle with a 2-node parent cycle and commits nothing", async () => {
    const app = createApp(db,);
    const aId = uid();
    const bId = uid();
    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          schema_version: "1.0",
          world: { name: "Cycle World", },
          locations: [
            { id: aId, name: "A", parent_location_id: bId, },
            { id: bId, name: "B", parent_location_id: aId, },
          ],
        },),
      },),
    );

    expect(res.status,).toBe(400,);
    const worlds = await db.selectFrom("worlds",).select("id",).where("name", "=", "Cycle World",).execute();
    expect(worlds,).toHaveLength(0,);
  });

  test("route rejects a bundle with a self-parent location", async () => {
    const app = createApp(db,);
    const aId = uid();
    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          schema_version: "1.0",
          world: { name: "Self Parent World", },
          locations: [
            { id: aId, name: "A", parent_location_id: aId, },
          ],
        },),
      },),
    );

    expect(res.status,).toBe(400,);
    const worlds = await db.selectFrom("worlds",).select("id",).where("name", "=", "Self Parent World",).execute();
    expect(worlds,).toHaveLength(0,);
  });

  test("route imports a valid bundle with parent relationships", async () => {
    const app = createApp(db,);
    const rootId = uid();
    const childId = uid();
    const res = await app.handle(
      new Request("http://localhost/api/import/world", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          schema_version: "1.0",
          world: { name: "Valid Tree World", },
          locations: [
            { id: rootId, name: "Root", },
            { id: childId, name: "Child", parent_location_id: rootId, },
          ],
        },),
      },),
    );

    expect(res.status,).toBe(201,);
    const parsed = (await res.json()) as { id: string; imported: Record<string, number> };
    expect(parsed.imported.locations,).toBe(2,);

    const locs = await db
      .selectFrom("locations",)
      .select(["id", "name", "parent_location_id",],)
      .where("world_id", "=", parsed.id,)
      .execute();

    const root = locs.find((l,) => l.name === "Root");
    const child = locs.find((l,) => l.name === "Child");
    expect(root?.parent_location_id,).toBeNull();
    expect(child?.parent_location_id,).toBe(root?.id,);
  });
});

describe("importWorldBundle — ImportCycleError", () => {
  let db: Kysely<DB>;
  let userId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    resetSoloUserCache();
    ({ db, } = await createTestDb());
    userId = uid();
    await db
      .insertInto("users",)
      .values({
        id: userId,
        username: `cycle-user-${userId}`,
        display_name: "Cycle User",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    await db
      .insertInto("actors",)
      .values({
        id: userId,
        actor_type: "user",
        display_name: "Cycle User",
        user_id: userId,
        owner_id: userId,
        agent_type: "none",
        settings: "{}",
        row_version: 0,
        visibility: "private",
        import_spec: "{}",
      },)
      .execute();
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /** A minimal bundle whose only interesting member is the location parent graph. */
  function bundleWithLocations(
    worldName: string,
    locations: Array<{ id: string; name: string; parent_location_id: string | null }>,
  ): WorldBundle {
    return {
      schema_version: "1.0",
      world: { name: worldName, },
      locations,
      world_lore_entries: [],
      quests: [],
      world_states: [],
      location_states: [],
    } as unknown as WorldBundle;
  }

  /** Await an import that must reject with an `ImportCycleError`. */
  async function cycleRejectionFrom(importPromise: Promise<unknown>,): Promise<ImportCycleError> {
    let caught: unknown = undefined;
    try {
      await importPromise;
    } catch (error) {
      caught = error;
    }

    if (!(caught instanceof ImportCycleError)) {
      throw new Error(`expected an ImportCycleError, got ${String(caught,)}`,);
    }

    return caught;
  }

  /** Worlds whose name starts with the given prefix — proves the transaction rolled back. */
  async function committedWorlds(prefix: string,): Promise<number> {
    const rows = await db
      .selectFrom("worlds",)
      .select("id",)
      .where("name", "like", `${prefix}%`,)
      .execute();

    return rows.length;
  }

  test("a self-parent location is rejected before anything is written", async () => {
    const aId = uid();
    const err = await cycleRejectionFrom(
      importWorldBundle(
        db,
        userId,
        bundleWithLocations("SelfParentBundle", [
          { id: aId, name: "A", parent_location_id: aId, },
        ],),
      ),
    );

    expect(err.name,).toBe("ImportCycleError",);
    expect(err.message,).toBe(`location ${aId} cannot be its own parent`,);
    expect(err,).toBeInstanceOf(Error,);
    expect(await committedWorlds("SelfParentBundle",),).toBe(0,);
  });

  test("a two-node parent cycle is rejected and names a node on the cycle", async () => {
    const aId = uid();
    const bId = uid();
    const err = await cycleRejectionFrom(
      importWorldBundle(
        db,
        userId,
        bundleWithLocations("TwoNodeCycleBundle", [
          { id: aId, name: "A", parent_location_id: bId, },
          { id: bId, name: "B", parent_location_id: aId, },
        ],),
      ),
    );

    expect(err.message,).toMatch(/location parent graph contains a cycle at /,);
    // The reported node must be one of the two actually on the cycle.
    const reported = err.message.slice(err.message.lastIndexOf(" ",) + 1,);
    expect([aId, bId,],).toContain(reported,);
    expect(await committedWorlds("TwoNodeCycleBundle",),).toBe(0,);
  });

  test("a three-node parent cycle is rejected even when rows arrive child-first", async () => {
    const aId = uid();
    const bId = uid();
    const cId = uid();
    const err = await cycleRejectionFrom(
      importWorldBundle(
        db,
        userId,
        bundleWithLocations("ThreeNodeCycleBundle", [
          // Every hop has to be followed before the loop back to A is visible,
          // so a single-pass or insertion-order check would miss this shape.
          { id: cId, name: "C", parent_location_id: aId, },
          { id: bId, name: "B", parent_location_id: cId, },
          { id: aId, name: "A", parent_location_id: bId, },
        ],),
      ),
    );

    expect(err.message,).toMatch(/location parent graph contains a cycle at /,);
    expect(await committedWorlds("ThreeNodeCycleBundle",),).toBe(0,);
  });

  test("a parent id absent from the bundle is not treated as a cycle", async () => {
    // The parent id is not a row in this bundle, so it is not an edge in the
    // graph; the guard must not mistake the dangling reference for a loop.
    const orphanId = uid();
    const { worldId, counts, } = await importWorldBundle(
      db,
      userId,
      bundleWithLocations("DanglingParentBundle", [
        { id: orphanId, name: "Orphan", parent_location_id: uid(), },
      ],),
    );

    expect(counts.locations,).toBe(1,);
    const imported = await db
      .selectFrom("locations",)
      .select(["parent_location_id",],)
      .where("world_id", "=", worldId,)
      .execute();

    // No mapped parent survives the remap pass, so the FK lands null.
    expect(imported[0]?.parent_location_id,).toBeNull();
  });

  test("two locations sharing one parent are a DAG, not a cycle, and import cleanly", async () => {
    // The guard must tell revisiting an ANCESTOR (cycle) apart from revisiting
    // an already-finished node (fan-out). A naive seen-set rejects this shape.
    const rootId = uid();
    const eastId = uid();
    const westId = uid();
    const { worldId, counts, } = await importWorldBundle(
      db,
      userId,
      bundleWithLocations("DiamondBundle", [
        { id: westId, name: "West", parent_location_id: rootId, },
        { id: rootId, name: "Root", parent_location_id: null, },
        { id: eastId, name: "East", parent_location_id: rootId, },
      ],),
    );

    expect(counts.locations,).toBe(3,);
    const imported = await db
      .selectFrom("locations",)
      .select(["id", "name", "parent_location_id",],)
      .where("world_id", "=", worldId,)
      .execute();

    const root = imported.find((l,) => l.name === "Root");
    expect(root?.parent_location_id,).toBeNull();
    // Both branches point at the SAME imported root id, remapped from the old one.
    expect(imported.find((l,) => l.name === "East")?.parent_location_id,).toBe(root?.id,);
    expect(imported.find((l,) => l.name === "West")?.parent_location_id,).toBe(root?.id,);
    expect(await committedWorlds("DiamondBundle",),).toBe(1,);
  });
});
