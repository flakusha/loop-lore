/**
 * Tests for character systems import/export routes (TASK-014).
 *
 * Covers:
 * - GET  /api/actors/:actorId/systems/export  (JSON download)
 * - POST /api/actors/:actorId/systems/export  (filtered export)
 * - POST /api/actors/:actorId/systems/import  (import data)
 * - POST /api/actors/:actorId/systems/import/url (import from URL, SSRF-safe)
 *
 * Guards: 401 unauthenticated, 403 non-owner, 400 invalid payload / URL.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, mock, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { CharacterSystemsExport, } from "../characters/exporters/character-systems";
import { TraitsService, } from "../characters/services/traits-service";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertAssets, insertCharacterWorldSetup, insertWorlds, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { characterIoRoutes, } from "./character-io";

/**
 * @param db
 * @param userId
 */
function createIoApp(db: TestDb["db"], userId: string | null,): Elysia {
  return new Elysia({ name: "test-character-io", },)
    .derive(() => ({ userId, userRole: userId ? "user" : null, }))
    // The URL-import guard resolves DNS before fetching, so the tests need a
    // resolver seam: a real lookup would fail closed in the sandbox.
    .use(
      characterIoRoutes({ database: db, resolveHost: () => Promise.resolve(["93.184.216.34",],), },),
    ) as unknown as Elysia;
}

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

/**
 * @param db
 * @param id
 */
async function seedUser(db: TestDb["db"], id: string,): Promise<void> {
  await db.insertInto("users",).values({
    id,
    username: `user-${id}`,
    display_name: "Test User",
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();
}

/**
 * @param db
 * @param id
 * @param ownerId
 */
async function seedActor(
  db: TestDb["db"],
  id: string,
  ownerId: string,
): Promise<void> {
  await db.insertInto("actors",).values({
    id,
    actor_type: "character",
    display_name: "Test Character",
    user_id: ownerId,
    owner_id: ownerId,
    agent_type: "npc",
    settings: "{}",
    visibility: "public",
    import_spec: "{}",
    content_rating: "sfw",
    template_overrides: "{}",
  },).execute();
}

/**
 * Seed a permanent trait so export has a non-empty section to filter.
 * @param db
 * @param actorId
 * @param name
 */
async function seedTrait(db: TestDb["db"], actorId: string, name: string,): Promise<void> {
  await TraitsService(db,).createPermanentTrait({
    actorId,
    category: "personality",
    name,
    value: "high",
  },);
}

// ── URL-import fetch stubbing (SSRF guard blocks real localhost) ──
const originalFetch = globalThis.fetch;

/**
 * @param handler
 */
function mockFetch(handler: (url: string,) => Response | Promise<Response>,): void {
  const mocked = mock(async (url: string | URL | Request, _init?: RequestInit,) => {
    const urlStr = typeof url === "string" ? url : (url instanceof URL ? url.href : url.url);
    return handler(urlStr,);
  },);

  Object.defineProperty(globalThis, "fetch", { value: mocked, writable: true, configurable: true, },);
}

/** */
function restoreFetch(): void {
  Object.defineProperty(globalThis, "fetch", { value: originalFetch, writable: true, configurable: true, },);
}

describe("characterIoRoutes", () => {
  let db: TestDb["db"];
  let sqlite: Database;
  const ownerId = uid();
  const actorId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    const testDb = await createTestDb();
    db = testDb.db;
    sqlite = testDb.sqlite;
    await seedUser(db, ownerId,);
    await seedActor(db, actorId, ownerId,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  describe("GET /systems/export", () => {
    test("returns 401 without authentication", async () => {
      const app = createIoApp(db, null,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export`,),
      );

      expect(res.status,).toBe(401,);
    });

    test("returns 403 for a non-owner", async () => {
      const otherId = uid();
      await seedUser(db, otherId,);
      const app = createIoApp(db, otherId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export`,),
      );

      expect(res.status,).toBe(403,);
    });

    test("returns valid CharacterSystemsExport JSON for the owner", async () => {
      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export`,),
      );

      expect(res.status,).toBe(200,);
      expect(res.headers.get("Content-Type",),).toContain("application/json",);

      const body = (await res.json()) as CharacterSystemsExport;
      expect(body.version,).toBe("1.0",);
      expect(body.characterId,).toBe(actorId,);
      expect(typeof body.exportedAt,).toBe("string",);
    });

    test("rejects an unsupported format query with 400", async () => {
      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export?format=yaml`,),
      );

      expect(res.status,).toBe(400,);
    });
  });

  describe("POST /systems/export (filtered export)", () => {
    test("includeTraits=false excludes the traits section", async () => {
      await seedTrait(db, actorId, "brave",);
      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ includeTraits: false, },),
        },),
      );

      expect(res.status,).toBe(200,);
      const body = (await res.json()) as CharacterSystemsExport;
      expect(body.traits,).toBeUndefined();
    });

    test("default (no filters) includes the traits section", async () => {
      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({},),
        },),
      );

      expect(res.status,).toBe(200,);
      const body = (await res.json()) as CharacterSystemsExport;
      expect(body.traits,).toBeDefined();
      expect(body.traits?.permanent?.length,).toBeGreaterThan(0,);
    });

    test("returns 401 without authentication", async () => {
      const app = createIoApp(db, null,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({},),
        },),
      );

      expect(res.status,).toBe(401,);
    });

    test("exports worldSetup when a worldId is provided", async () => {
      const worldId = uid();
      await insertWorlds(db, ownerId, "Test World", { id: worldId, } as never,);
      await insertCharacterWorldSetup(db, actorId, worldId, {
        starting_inventory: JSON.stringify([{ item_id: "sword", quantity: 2, },],),
        scenario_override: "In the Ashen Wastes",
        system_prompt_override: "You are a wasteland guide",
        backstory: "Born in the wastes",
      } as never,);

      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ worldId, },),
        },),
      );

      expect(res.status,).toBe(200,);
      const body = (await res.json()) as CharacterSystemsExport;
      expect(body.worldSetup,).toBeDefined();
      expect(body.worldSetup?.scenarioOverride,).toBe("In the Ashen Wastes",);
      expect(body.worldSetup?.systemPromptOverride,).toBe("You are a wasteland guide",);
      expect(body.worldSetup?.backstory,).toBe("Born in the wastes",);
      expect(body.worldSetup?.startingInventory,).toHaveLength(1,);
    });

    test("includeWorldSetup=false excludes the worldSetup section", async () => {
      const worldId = uid();
      await insertWorlds(db, ownerId, "Test World", { id: worldId, } as never,);
      await insertCharacterWorldSetup(db, actorId, worldId, {
        scenario_override: "In the Ashen Wastes",
      },);

      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/export`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ worldId, includeWorldSetup: false, },),
        },),
      );

      expect(res.status,).toBe(200,);
      const body = (await res.json()) as CharacterSystemsExport;
      expect(body.worldSetup,).toBeUndefined();
    });
  });

  describe("POST /systems/import", () => {
    test("returns 400 when version is missing (invalid data)", async () => {
      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ characterId: actorId, },),
        },),
      );

      expect(res.status,).toBe(400,);
    });

    test("returns 401 without authentication", async () => {
      const app = createIoApp(db, null,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ version: "1.0", },),
        },),
      );

      expect(res.status,).toBe(401,);
    });

    test("imports traits, mood, and relationships and reports counts", async () => {
      const targetActorId = uid();
      await seedUser(db, targetActorId,);
      await seedActor(db, targetActorId, ownerId,);

      const payload: CharacterSystemsExport = {
        version: "1.0",
        exportedAt: new Date().toISOString(),
        characterId: actorId,
        traits: {
          permanent: [{ name: "loyal", value: "yes", category: "personality", },],
          world: [],
          location: [],
        },
        mood: {
          happiness: 80,
          baseMood: "cheerful",
          currentMood: "happy",
          moodStability: 0.5,
          expressionModifiers: {},
        },
        relationships: [{
          targetActorId,
          relationshipType: "friend",
          standing: 5,
          trust: 3,
          familiarity: 2,
          isBidirectional: true,
          metadata: {},
        },],
      };

      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(payload,),
        },),
      );

      expect(res.status,).toBe(201,);
      const body = (await res.json()) as {
        success: boolean;
        imported: Record<string, number | boolean>;
        errors: string[];
      };

      expect(body.success,).toBe(true,);
      expect(body.imported.traits,).toBe(1,);
      expect(body.imported.mood,).toBe(true,);
      expect(body.imported.relationships,).toBe(1,);
      expect(body.errors,).toHaveLength(0,);
    });

    test("imports worldSetup only when a worldId is provided", async () => {
      const worldId = uid();
      const targetActorId = uid();
      await insertWorlds(db, ownerId, "Test World", { id: worldId, } as never,);
      await seedUser(db, targetActorId,);
      await seedActor(db, targetActorId, ownerId,);

      const payload = {
        version: "1.0",
        exportedAt: new Date().toISOString(),
        characterId: targetActorId,
        worldSetup: {
          startingInventory: [{ item_id: "sword", quantity: 2, },],
          loreEntries: [],
          backstory: "Wasteland wanderer",
          scenarioOverride: "Ashen wastes",
          systemPromptOverride: null,
          initialState: {},
        },
      };

      const app = createIoApp(db, ownerId,);

      // Without worldId, world setup is skipped.
      const noWorld = await app.handle(
        new Request(`http://localhost/api/actors/${targetActorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(payload,),
        },),
      );

      expect(noWorld.status,).toBe(201,);
      const noWorldBody = (await noWorld.json()) as { imported: Record<string, number | boolean> };
      expect(noWorldBody.imported.worldSetup,).toBe(false,);

      // With worldId, the bundle is imported.
      const withWorld = await app.handle(
        new Request(`http://localhost/api/actors/${targetActorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ ...payload, worldId, },),
        },),
      );

      expect(withWorld.status,).toBe(201,);
      const withWorldBody = (await withWorld.json()) as { imported: Record<string, number | boolean> };
      expect(withWorldBody.imported.worldSetup,).toBe(true,);

      const row = await db
        .selectFrom("character_world_setup",)
        .where("actor_id", "=", targetActorId,)
        .where("world_id", "=", worldId,)
        .selectAll()
        .executeTakeFirst();

      expect(row?.scenario_override,).toBe("Ashen wastes",);
      expect(row?.system_prompt_override,).toBeNull();
      expect(row?.backstory,).toBe("Wasteland wanderer",);
    });

    test("imports world-scoped traits only when a worldId is provided", async () => {
      const worldId = uid();
      const targetActorId = uid();
      await insertWorlds(db, ownerId, "Test World", { id: worldId, } as never,);
      await seedUser(db, targetActorId,);
      await seedActor(db, targetActorId, ownerId,);

      const payload = {
        version: "1.0",
        exportedAt: new Date().toISOString(),
        characterId: targetActorId,
        traits: {
          permanent: [],
          world: [{ name: "realm", value: "Ashen", category: "world", },],
          location: [],
        },
      };

      // Without a worldId, world traits are skipped (0 imported).
      const app = createIoApp(db, ownerId,);
      const noWorld = await app.handle(
        new Request(`http://localhost/api/actors/${targetActorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(payload,),
        },),
      );

      expect(noWorld.status,).toBe(201,);
      const noWorldBody = (await noWorld.json()) as { imported: Record<string, number | boolean> };
      expect(noWorldBody.imported.traits,).toBe(0,);

      // With a worldId in the body, the world trait is imported.
      const withWorld = await app.handle(
        new Request(`http://localhost/api/actors/${targetActorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ ...payload, worldId, },),
        },),
      );

      expect(withWorld.status,).toBe(201,);
      const withWorldBody = (await withWorld.json()) as { imported: Record<string, number | boolean> };
      expect(withWorldBody.imported.traits,).toBe(1,);

      const worldTrait = await db
        .selectFrom("character_world_traits",)
        .where("actor_id", "=", targetActorId,)
        .where("world_id", "=", worldId,)
        .selectAll()
        .executeTakeFirst();

      expect(worldTrait?.trait_name,).toBe("realm",);
    });

    test("rejects a bundle targeting another user's world and writes no world-scoped rows", async () => {
      const aUserId = uid();
      const bUserId = uid();
      const bActorId = uid();
      const bTargetActorId = uid();
      const aWorldId = uid();
      await seedUser(db, aUserId,);
      await seedUser(db, bUserId,);
      await insertWorlds(db, aUserId, "A's World", { id: aWorldId, } as never,);
      await seedActor(db, bActorId, bUserId,);
      await seedActor(db, bTargetActorId, bUserId,);

      const payload = {
        version: "1.0",
        exportedAt: new Date().toISOString(),
        characterId: bActorId,
        traits: {
          permanent: [],
          world: [{ name: "realm", value: "Ashen", category: "world", },],
          location: [],
        },
        mood: {
          happiness: 55,
          baseMood: "calm",
          currentMood: "calm",
          moodStability: 0.5,
          expressionModifiers: {},
        },
        relationships: [{
          targetActorId: bTargetActorId,
          relationshipType: "friend",
          standing: 5,
          trust: 3,
          familiarity: 2,
          isBidirectional: true,
          metadata: {},
        },],
        worldSetup: {
          worldId: aWorldId,
          startingInventory: [],
          loreEntries: [],
          backstory: "Sneaky",
          scenarioOverride: "Taken over",
          systemPromptOverride: null,
          initialState: {},
        },
        worldId: aWorldId,
      };

      const app = createIoApp(db, bUserId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${bActorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(payload,),
        },),
      );

      expect(res.status,).toBe(403,);

      const traits = await db
        .selectFrom("character_world_traits",)
        .where("world_id", "=", aWorldId,)
        .selectAll()
        .execute();

      const setups = await db
        .selectFrom("character_world_setup",)
        .where("world_id", "=", aWorldId,)
        .selectAll()
        .execute();

      const moods = await db
        .selectFrom("character_mood",)
        .where("world_id", "=", aWorldId,)
        .selectAll()
        .execute();

      const relationships = await db
        .selectFrom("character_relationships",)
        .where("world_id", "=", aWorldId,)
        .selectAll()
        .execute();

      expect(traits,).toHaveLength(0,);
      expect(setups,).toHaveLength(0,);
      expect(moods,).toHaveLength(0,);
      expect(relationships,).toHaveLength(0,);
    });

    test("rejects an avatar asset owned by another user without writing rows", async () => {
      const aUserId = uid();
      const bUserId = uid();
      const bActorId = uid();
      const foreignAssetId = uid();
      await seedUser(db, aUserId,);
      await seedUser(db, bUserId,);
      await seedActor(db, bActorId, bUserId,);
      await insertAssets(db, aUserId, "foreign.png", "image/png", "image", 1024, "/assets/foreign.png", {
        id: foreignAssetId,
      },);

      const payload: CharacterSystemsExport = {
        version: "1.0",
        exportedAt: new Date().toISOString(),
        characterId: bActorId,
        avatars: {
          avatars: [{ assetId: foreignAssetId, label: "default", },],
        },
      };

      const app = createIoApp(db, bUserId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${bActorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(payload,),
        },),
      );

      expect(res.status,).toBe(404,);

      const avatars = await db
        .selectFrom("character_avatars",)
        .where("actor_id", "=", bActorId,)
        .selectAll()
        .execute();

      const links = await db
        .selectFrom("asset_links",)
        .where("asset_id", "=", foreignAssetId,)
        .selectAll()
        .execute();

      expect(avatars,).toHaveLength(0,);
      expect(links,).toHaveLength(0,);
    });

    test("owner-scoped import succeeds and writes world-scoped and avatar rows", async () => {
      const worldId = uid();
      const targetActorId = uid();
      const targetActor2 = uid();
      const assetId = uid();
      await insertWorlds(db, ownerId, "Owner World", { id: worldId, } as never,);
      await seedActor(db, targetActorId, ownerId,);
      await seedActor(db, targetActor2, ownerId,);
      await insertAssets(db, ownerId, "own.png", "image/png", "image", 1024, "/assets/own.png", { id: assetId, },);

      const payload = {
        version: "1.0",
        exportedAt: new Date().toISOString(),
        characterId: targetActorId,
        traits: {
          permanent: [],
          world: [{ name: "realm", value: "Ashen", category: "world", },],
          location: [],
        },
        mood: {
          happiness: 70,
          baseMood: "calm",
          currentMood: "happy",
          moodStability: 0.5,
          expressionModifiers: {},
        },
        relationships: [{
          targetActorId: targetActor2,
          relationshipType: "friend",
          standing: 5,
          trust: 3,
          familiarity: 2,
          isBidirectional: true,
          metadata: {},
        },],
        avatars: { avatars: [{ assetId, label: "default", },], },
        worldSetup: {
          worldId,
          startingInventory: [],
          loreEntries: [],
          backstory: "Owner",
          scenarioOverride: null,
          systemPromptOverride: null,
          initialState: {},
        },
        worldId,
      };

      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${targetActorId}/systems/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(payload,),
        },),
      );

      expect(res.status,).toBe(201,);
      const body = (await res.json()) as {
        success: boolean;
        imported: Record<string, number | boolean>;
      };

      expect(body.success,).toBe(true,);
      expect(body.imported.traits,).toBe(1,);
      expect(body.imported.mood,).toBe(true,);
      expect(body.imported.relationships,).toBe(1,);
      expect(body.imported.avatars,).toBe(1,);
      expect(body.imported.worldSetup,).toBe(true,);

      const worldTrait = await db
        .selectFrom("character_world_traits",)
        .where("actor_id", "=", targetActorId,)
        .where("world_id", "=", worldId,)
        .selectAll()
        .executeTakeFirst();

      const worldSetup = await db
        .selectFrom("character_world_setup",)
        .where("actor_id", "=", targetActorId,)
        .where("world_id", "=", worldId,)
        .selectAll()
        .executeTakeFirst();

      const avatar = await db
        .selectFrom("character_avatars",)
        .where("actor_id", "=", targetActorId,)
        .selectAll()
        .executeTakeFirst();

      const link = await db
        .selectFrom("asset_links",)
        .where("asset_id", "=", assetId,)
        .where("entity_id", "=", targetActorId,)
        .selectAll()
        .executeTakeFirst();

      expect(worldTrait?.trait_name,).toBe("realm",);
      expect(worldSetup?.backstory,).toBe("Owner",);
      expect(avatar?.asset_id,).toBe(assetId,);
      expect(link,).toBeDefined();
    });
  });

  describe("POST /systems/import/url", () => {
    test("returns 400 for a non-http(s) protocol (SSRF guard)", async () => {
      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/import/url`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ url: "ftp://example.com/data.json", },),
        },),
      );

      expect(res.status,).toBe(400,);
    });

    test("returns 400 for a loopback/private address (SSRF guard)", async () => {
      const app = createIoApp(db, ownerId,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/import/url`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ url: "http://169.254.169.254/meta", },),
        },),
      );

      expect(res.status,).toBe(400,);
    });

    test("returns 401 without authentication", async () => {
      const app = createIoApp(db, null,);
      const res = await app.handle(
        new Request(`http://localhost/api/actors/${actorId}/systems/import/url`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ url: "https://example.com/data.json", },),
        },),
      );

      expect(res.status,).toBe(401,);
    });

    test("imports data fetched from a valid URL", async () => {
      const payload: CharacterSystemsExport = {
        version: "1.0",
        exportedAt: new Date().toISOString(),
        characterId: actorId,
      };

      mockFetch((url,) => {
        expect(url,).toContain("data.example.com",);
        return Response.json(payload, { status: 200, },);
      },);

      try {
        const app = createIoApp(db, ownerId,);
        const res = await app.handle(
          new Request(`http://localhost/api/actors/${actorId}/systems/import/url`, {
            method: "POST",
            headers: { "Content-Type": "application/json", },
            body: JSON.stringify({ url: "https://data.example.com/char.json", },),
          },),
        );

        expect(res.status,).toBe(201,);
        const body = (await res.json()) as { success: boolean; errors: string[] };
        expect(body.success,).toBe(true,);
        expect(body.errors,).toHaveLength(0,);
      } finally {
        restoreFetch();
      }
    });

    test("returns 400 when the remote fetch fails", async () => {
      mockFetch(() => new Response("not found", { status: 404, },));
      try {
        const app = createIoApp(db, ownerId,);
        const res = await app.handle(
          new Request(`http://localhost/api/actors/${actorId}/systems/import/url`, {
            method: "POST",
            headers: { "Content-Type": "application/json", },
            body: JSON.stringify({ url: "https://data.example.com/missing.json", },),
          },),
        );

        expect(res.status,).toBe(400,);
      } finally {
        restoreFetch();
      }
    });
  });
});
