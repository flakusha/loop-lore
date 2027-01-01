// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import {
  LoreEntryStatus,
  LorePosition,
  PublicationStatus,
  QuestStatus,
  QuestType,
  WorldKind,
  WorldVisibility,
} from "../../db/enums-story";
import { LOCATION_DEPTH_LIMIT, } from "../../db/enums-story/world";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import type { WorldBundle, } from "../export-shared";
import { ImportCycleError, importWorldBundle, } from "./bundle";

let testDb: TestDb;
let userId: string;

beforeAll(async () => {
  testDb = await createTestDb();
  userId = await insertUsers(testDb.db, "bundle-import-owner", "Bundle Import Owner", {
    id: "bundle-import-owner",
  },);
},);

afterAll(async () => {
  await testDb.db.destroy();
  testDb.sqlite.close();
},);

interface BundleLocation {
  id: string;
  name: string;
  parent_location_id: string | null;
  world_id?: string;
}

/** Hand-built bundle; `world_id` is optional as in the older import fixtures. */
function makeBundle(name: string, locations: BundleLocation[], worldId?: string,): WorldBundle {
  return {
    schema_version: "1.0",
    world: worldId ? { id: worldId, name, } : { name, },
    locations,
    world_lore_entries: [],
    quests: [],
    world_states: [],
    location_states: [],
  } as unknown as WorldBundle;
}

async function rejectionFrom(promise: Promise<unknown>,): Promise<ImportCycleError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ImportCycleError) { return error; }
    throw error;
  }

  throw new Error("expected the import to be rejected",);
}

/** Worlds committed under a bundle name — zero proves the guard ran before any insert. */
async function committedWorlds(name: string,): Promise<number> {
  const rows = await testDb.db
    .selectFrom("worlds",)
    .select("id",)
    .where("name", "=", name,)
    .execute();

  return rows.length;
}

describe("importWorldBundle — parent graph guard", () => {
  test("rejects a self-parent graph before writing", async () => {
    const locationId = randomUUID();
    const name = "BundleSelfParent";
    const error = await rejectionFrom(
      importWorldBundle(
        testDb.db,
        userId,
        makeBundle(name, [
          { id: locationId, name: "A", parent_location_id: locationId, },
        ],),
      ),
    );

    expect(error.message,).toBe(`location ${locationId} cannot be its own parent`,);
    expect(await committedWorlds(name,),).toBe(0,);
  });

  test("rejects a cross-world parent before writing", async () => {
    const parentId = randomUUID();
    const childId = randomUUID();
    const name = "BundleCrossWorld";
    const error = await rejectionFrom(
      importWorldBundle(
        testDb.db,
        userId,
        makeBundle(name, [
          { id: parentId, name: "ForeignRoot", parent_location_id: null, world_id: "foreign-world", },
          { id: childId, name: "Child", parent_location_id: parentId, world_id: "home-world", },
        ],),
      ),
    );

    expect(error.message,).toBe(`location ${childId} has a cross-world parent`,);
    expect(await committedWorlds(name,),).toBe(0,);
  });

  test("rejects a graph deeper than the depth limit before writing", async () => {
    const worldId = randomUUID();
    const name = "BundleOverDepth";
    const ids = Array.from({ length: LOCATION_DEPTH_LIMIT + 1, }, () => randomUUID(),);
    const locations = ids.map((id, index,) => ({
      id,
      name: `Level${index + 1}`,
      parent_location_id: index === 0 ? null : ids[index - 1]!,
      world_id: worldId,
    }));

    const error = await rejectionFrom(
      importWorldBundle(testDb.db, userId, makeBundle(name, locations, worldId,),),
    );

    expect(error.message,).toMatch(/exceeds depth limit/,);
    expect(await committedWorlds(name,),).toBe(0,);
  });

  test("imports a valid two-level graph with remapped parent and path", async () => {
    const worldId = randomUUID();
    const rootId = randomUUID();
    const childId = randomUUID();
    const name = "BundleValid";
    const { worldId: importedId, counts, } = await importWorldBundle(
      testDb.db,
      userId,
      makeBundle(name, [
        { id: rootId, name: "Root", parent_location_id: null, world_id: worldId, },
        { id: childId, name: "Child", parent_location_id: rootId, world_id: worldId, },
      ], worldId,),
    );

    expect(counts.locations,).toBe(2,);
    expect(await committedWorlds(name,),).toBe(1,);
    const locations = await testDb.db
      .selectFrom("locations",)
      .select(["id", "name", "parent_location_id", "path",],)
      .where("world_id", "=", importedId,)
      .orderBy("name", "asc",)
      .execute();

    const [child, root,] = locations;
    expect(root?.name,).toBe("Root",);
    expect(root?.parent_location_id,).toBeNull();
    expect(child?.parent_location_id,).toBe(root?.id,);
    expect(child?.path,).toBe(`/${root?.id}/${child?.id}/`,);
  });
});

describe("importWorldBundle — enum vocabulary", () => {
  test("coerces out-of-vocabulary enum values to defaults without a 500", async () => {
    // quests.creator_id references actors.id (same id as the importing user).
    await insertActors(testDb.db, "Bundle Import Owner", { id: userId, },);
    const name = "BundleBadEnums";
    const bundle = {
      world: { name, publication_status: "pwned", kind: "pwned", visibility: "pwned", },
      locations: [{ id: randomUUID(), name: "Root", parent_location_id: null, publication_status: "pwned", },],
      world_lore_entries: [
        { name: "Lore", content: "text", enabled: "nope", position: "pwned", },
      ],
      quests: [
        { name: "Quest", type: "pwned", status: "pwned", },
      ],
      world_states: [],
      location_states: [],
    } as unknown as WorldBundle;

    const { worldId, counts, } = await importWorldBundle(testDb.db, userId, bundle,);
    expect(counts.locations,).toBe(1,);
    expect(counts.world_lore_entries,).toBe(1,);
    expect(counts.quests,).toBe(1,);

    const world = await testDb.db
      .selectFrom("worlds",)
      .select(["publication_status", "kind", "visibility",],)
      .where("id", "=", worldId,)
      .executeTakeFirstOrThrow();

    expect(world.publication_status,).toBe(PublicationStatus.Draft,);
    expect(world.kind,).toBe(WorldKind.Rpg,);
    expect(world.visibility,).toBe(WorldVisibility.Private,);

    const location = await testDb.db
      .selectFrom("locations",)
      .select("publication_status",)
      .where("world_id", "=", worldId,)
      .executeTakeFirstOrThrow();

    expect(location.publication_status,).toBe(PublicationStatus.Draft,);

    const lore = await testDb.db
      .selectFrom("world_lore_entries",)
      .select(["enabled", "position",],)
      .where("world_id", "=", worldId,)
      .executeTakeFirstOrThrow();

    expect(lore.enabled,).toBe(LoreEntryStatus.Enabled,);
    expect(lore.position,).toBe(LorePosition.InChar,);

    const quest = await testDb.db
      .selectFrom("quests",)
      .select(["type", "status",],)
      .where("world_id", "=", worldId,)
      .executeTakeFirstOrThrow();

    expect(quest.type,).toBe(QuestType.Discovery,);
    expect(quest.status,).toBe(QuestStatus.Active,);
  });
});

describe("importWorldBundle — chunked inserts", () => {
  test("imports more rows than one INSERT chunk holds, ids distinct and counted", async () => {
    const actorId = randomUUID();
    await insertUsers(testDb.db, `chunk-${actorId}`, "Bundle Chunk Owner", { id: actorId, },);
    await insertActors(testDb.db, "Bundle Chunk Owner", { id: actorId, },);

    const COUNT = 450; // INSERT_CHUNK is 200, so this spans three chunks.
    const states = Array.from({ length: COUNT, }, (_, index,) => ({
      snapshot: JSON.stringify({ turn: index, },),
      description: `state ${index}`,
    }),);

    const bundle = {
      world: { name: "BundleChunked", },
      locations: [],
      world_lore_entries: [],
      quests: [],
      world_states: states,
      location_states: [],
    } as unknown as WorldBundle;

    const { worldId, counts, } = await importWorldBundle(testDb.db, actorId, bundle,);
    expect(counts.world_states,).toBe(COUNT,);

    const rows = await testDb.db
      .selectFrom("world_states",)
      .select(["id", "description",],)
      .where("world_id", "=", worldId,)
      .execute();

    expect(rows.length,).toBe(COUNT,);
    // Per-row payloads survive chunking; every row inserted exactly once.
    const descriptions = rows
      .map((row,) => Number((row.description ?? "state -1").slice("state ".length,),))
      .sort((a, b,) => a - b);

    expect(descriptions,).toEqual(Array.from({ length: COUNT, }, (_, index,) => index,),);
    expect(new Set(rows.map((row,) => row.id),).size,).toBe(COUNT,);
  });
});

describe("importWorldBundle — id remapping", () => {
  test("remaps location lore scope and quest unlock rewards to fresh ids", async () => {
    const actorId = randomUUID();
    await insertUsers(testDb.db, `remap-${actorId}`, "Bundle Remap Owner", { id: actorId, },);
    await insertActors(testDb.db, "Bundle Remap Owner", { id: actorId, },);

    const oldLocationId = randomUUID();
    const oldMainQuestId = randomUUID();
    const oldSubQuestId = randomUUID();
    const name = "BundleRemap";
    const bundle = {
      world: { name, },
      locations: [
        { id: oldLocationId, name: "Room", parent_location_id: null, },
      ],
      world_lore_entries: [
        {
          name: "RoomLore",
          content: "hidden",
          audience_scope: JSON.stringify({
            subject: { kind: "location", locationId: oldLocationId, },
            requires_presence: true,
          },),
        },
      ],
      quests: [
        {
          id: oldMainQuestId,
          name: "MainQuest",
          rewards: JSON.stringify({ xp: 50, unlockQuests: [oldSubQuestId,], },),
        },
        { id: oldSubQuestId, name: "SubQuest", rewards: "[]", },
      ],
      world_states: [],
      location_states: [],
    } as unknown as WorldBundle;

    const { worldId: importedId, counts, } = await importWorldBundle(testDb.db, actorId, bundle,);
    expect(counts.locations,).toBe(1,);
    expect(counts.world_lore_entries,).toBe(1,);
    expect(counts.quests,).toBe(2,);

    const location = await testDb.db
      .selectFrom("locations",)
      .select("id",)
      .where("world_id", "=", importedId,)
      .executeTakeFirstOrThrow();

    const lore = await testDb.db
      .selectFrom("world_lore_entries",)
      .select("audience_scope",)
      .where("world_id", "=", importedId,)
      .executeTakeFirstOrThrow();

    const quests = await testDb.db
      .selectFrom("quests",)
      .select(["id", "name", "rewards",],)
      .where("world_id", "=", importedId,)
      .execute();

    const mainQuest = quests.find((quest,) => quest.name === "MainQuest");
    const subQuest = quests.find((quest,) => quest.name === "SubQuest");
    expect(mainQuest,).toBeDefined();
    expect(subQuest,).toBeDefined();

    const scope = JSON.parse(lore.audience_scope ?? "null",) as {
      subject?: { kind?: string; locationId?: string };
    };

    expect(scope.subject?.locationId,).toBe(location.id,);
    expect(location.id,).not.toBe(oldLocationId,);
    expect(lore.audience_scope,).not.toContain(oldLocationId,);

    const rewards = JSON.parse(mainQuest?.rewards ?? "null",) as {
      xp?: number;
      unlockQuests?: string[];
    };

    expect(rewards.xp,).toBe(50,);
    expect(rewards.unlockQuests,).toEqual([subQuest!.id,],);
    expect(mainQuest?.id,).not.toBe(oldMainQuestId,);
    expect(subQuest?.id,).not.toBe(oldSubQuestId,);
    expect(mainQuest?.rewards,).not.toContain(oldSubQuestId,);

    const storedRows = JSON.stringify([location, lore, ...quests,],);
    expect(storedRows,).not.toContain(oldLocationId,);
    expect(storedRows,).not.toContain(oldMainQuestId,);
    expect(storedRows,).not.toContain(oldSubQuestId,);
  });

  test("clears unmapped lore location scope and drops unmapped unlock quests", async () => {
    const actorId = randomUUID();
    await insertUsers(testDb.db, `unmapped-${actorId}`, "Bundle Unmapped Owner", { id: actorId, },);
    await insertActors(testDb.db, "Bundle Unmapped Owner", { id: actorId, },);

    const locationId = randomUUID();
    const missingLocationId = randomUUID();
    const missingQuestId = randomUUID();
    const bundle = {
      world: { name: "BundleUnmapped", },
      locations: [{ id: locationId, name: "Room", parent_location_id: null, },],
      world_lore_entries: [
        {
          name: "StaleLore",
          content: "hidden",
          audience_scope: JSON.stringify({
            subject: { kind: "location", locationId: missingLocationId, },
            requires_presence: true,
          },),
        },
      ],
      quests: [
        {
          name: "StaleReward",
          rewards: JSON.stringify({
            xp: 25,
            unlockQuests: [missingQuestId,],
            loreUnlocks: ["kept",],
          },),
        },
      ],
      world_states: [],
      location_states: [],
    } as unknown as WorldBundle;

    const { worldId: importedId, } = await importWorldBundle(testDb.db, actorId, bundle,);
    const lore = await testDb.db
      .selectFrom("world_lore_entries",)
      .select("audience_scope",)
      .where("world_id", "=", importedId,)
      .executeTakeFirstOrThrow();

    expect(lore.audience_scope,).toBeNull();

    const quest = await testDb.db
      .selectFrom("quests",)
      .select("rewards",)
      .where("world_id", "=", importedId,)
      .executeTakeFirstOrThrow();

    expect(JSON.parse(quest.rewards,),).toEqual({
      xp: 25,
      unlockQuests: [],
      loreUnlocks: ["kept",],
    },);

    expect(quest.rewards,).not.toContain(missingQuestId,);
  });
});
