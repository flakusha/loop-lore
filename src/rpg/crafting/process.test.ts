// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for `CraftingProcessService` (craft attempts against a real test DB).
 *
 * Covers: successful craft (consume → produce → record), critical success,
 * failure (no output, attempt recorded), station gating (required / unknown /
 * inactive / type mismatch), material saving on failure, insufficient
 * materials with rollback, exact-quantity row deletion, output stacking
 * across attempts, and attempt read-back (`getAttempt` / `listAttempts`).
 *
 * `Math.random` is pinned per test so rolls are deterministic.
 */
import { describe, expect, test, } from "bun:test";
import { type Kysely, sql, } from "kysely";
import { CraftingAttemptStatus, EquipState, StackableState, } from "../../db/enums";
import { CraftingStationType, } from "../../db/enums-crafting";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorItems,
  insertActors,
  insertCraftingAttempts,
  insertCraftingStationDefs,
  insertCraftingStationInstances,
  insertItems,
  insertProfessions,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { CraftingProcessService, } from "./process";

/** Run `fn` with `Math.random` pinned to `value`. */
async function withRandom<T,>(value: number, fn: () => Promise<T>,): Promise<T> {
  const orig = Math.random;
  Math.random = () => value;
  try {
    return await fn();
  } finally {
    Math.random = orig;
  }
}

interface Seed {
  db: Kysely<DB>;
  userId: string;
  actorId: string;
  worldId: string;
  recipeId: string;
  materialItemId: string;
  outputItemId: string;
}

interface SeedOpts {
  oreQuantity?: number;
  baseSuccessChance?: number;
  baseQualityMin?: number;
  baseQualityMax?: number;
  perfectThreshold?: number;
  materialQuantity?: number;
  materialStackable?: StackableState;
  stationTypeRequired?: CraftingStationType | null;
  outputQuantity?: number;
  outputStackable?: StackableState;
  outputMaxStack?: number;
  outputApproved?: boolean;
  materialMaxStack?: number;
}

/** Seed user → world → actor → material/output items → recipe → stock. */
async function seed(opts: SeedOpts = {},): Promise<Seed> {
  const { db, } = await createTestDb();
  const userId = uid();
  await insertUsers(db, `user-${userId}`, "Crafter", {
    id: userId,
    role: "solo",
    status: "active",
    settings: "{}",
  } as never,);

  const worldId = uid();
  await insertWorlds(db, userId, "Craft World", { id: worldId, } as never,);
  const actorId = uid();
  await insertActors(db, "Crafter", { id: actorId, user_id: userId, } as never,);
  const materialItemId = uid();
  const outputItemId = uid();
  await insertItems(
    db,
    worldId,
    "Ore",
    "consumable",
    {
      id: materialItemId,
      // `items.stackable` defaults to `unique` in the schema; the merge
      // expectations in these tests need explicit stackable definitions.
      stackable: opts.materialStackable ?? StackableState.Stackable,
      max_stack: opts.materialMaxStack,
      approved_at: new Date().toISOString(),
    } as never,
  );

  await insertItems(
    db,
    worldId,
    "Ingot",
    "material",
    {
      id: outputItemId,
      stackable: opts.outputStackable ?? StackableState.Stackable,
      max_stack: opts.outputMaxStack,
      approved_at: opts.outputApproved === false
        ? null
        : new Date().toISOString(),
    } as never,
  );

  const recipeId = uid();
  const now = new Date().toISOString();
  await db.insertInto("crafting_recipes",).values({
    id: recipeId,
    world_id: worldId,
    name: "Smelt Ingot",
    description: null,
    discipline: "smithing",
    tier: 1,
    level_required: 1,
    output_item_id: outputItemId,
    output_quantity: opts.outputQuantity ?? 1,
    crafting_time_seconds: 1,
    base_success_chance: opts.baseSuccessChance ?? 1,
    base_quality_min: opts.baseQualityMin ?? 1,
    base_quality_max: opts.baseQualityMax ?? 10,
    perfect_threshold: opts.perfectThreshold ?? 100,
    station_type_required: opts.stationTypeRequired ?? null,
    discovered_by_default: 1,
    tags: "[]",
    created_at: now,
    updated_at: now,
  },).execute();

  await db.insertInto("crafting_recipe_materials",).values({
    id: uid(),
    recipe_id: recipeId,
    item_id: materialItemId,
    quantity: opts.materialQuantity ?? 2,
    slot_type: "required",
    quality_requirement: null,
    bonus_effect: null,
    sort_order: 1,
    created_at: now,
  },).execute();

  await insertActorItems(db, actorId, "Ore", "consumable", {
    quantity: opts.oreQuantity ?? 10,
    // Linked stock, as post-073 rows are; loose legacy rows never merge.
    item_id: materialItemId,
  } as never,);

  return { db, userId, actorId, worldId, recipeId, materialItemId, outputItemId, };
}

/** Read an actor's quantity of a named item (0 when absent). */
async function stockOf(db: Kysely<DB>, actorId: string, name: string,): Promise<number> {
  const row = await db.selectFrom("actor_items",).select("quantity",)
    .where("actor_id", "=", actorId,).where("name", "=", name,)
    .executeTakeFirst();

  return row?.quantity ?? 0;
}

describe("attemptCraft", () => {
  test("success consumes materials, produces output, records the attempt", async () => {
    const s = await seed();
    try {
      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      expect(result.status,).toBe(CraftingAttemptStatus.Success,);
      expect(result.quality,).toBe(1,);
      expect(result.outputItemId,).toBe(s.outputItemId,);
      expect(result.outputQuantity,).toBe(1,);
      expect(result.materialsConsumed,).toEqual([{ itemId: s.materialItemId, quantity: 2, },],);
      expect(result.materialsSaved,).toEqual([],);
      expect(await stockOf(s.db, s.actorId, "Ore",),).toBe(8,);
      expect(await stockOf(s.db, s.actorId, "Ingot",),).toBe(1,);
      const stored = await svc.getAttempt(result.attemptId,);
      expect(stored?.status,).toBe(CraftingAttemptStatus.Success,);
      expect(stored?.materialsUsed,).toEqual([{ itemId: s.materialItemId, quantity: 2, },],);
    } finally {
      await s.db.destroy();
    }
  });

  test("critical success when quality meets the perfect threshold", async () => {
    const s = await seed({ baseQualityMin: 10, baseQualityMax: 10, perfectThreshold: 10, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      expect(result.status,).toBe(CraftingAttemptStatus.CriticalSuccess,);
      expect(result.quality,).toBe(10,);
    } finally {
      await s.db.destroy();
    }
  });

  test("failure consumes materials but yields no output", async () => {
    const s = await seed({ baseSuccessChance: 0, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0.99,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      expect(result.status,).toBe(CraftingAttemptStatus.Failure,);
      expect(result.quality,).toBe(0,);
      expect(result.outputItemId,).toBeNull();
      expect(result.materialsConsumed,).toEqual([{ itemId: s.materialItemId, quantity: 2, },],);
      expect(result.materialsSaved,).toEqual([],);
      expect(await stockOf(s.db, s.actorId, "Ore",),).toBe(8,);
      expect(await stockOf(s.db, s.actorId, "Ingot",),).toBe(0,);
      // The failed attempt itself is recorded with its consumed materials.
      const stored = await svc.getAttempt(result.attemptId,);
      expect(stored?.status,).toBe(CraftingAttemptStatus.Failure,);
      expect(stored?.materialsUsed,).toEqual([{ itemId: s.materialItemId, quantity: 2, },],);
      expect(stored?.outputItemId,).toBeNull();
    } finally {
      await s.db.destroy();
    }
  });

  test("output stacks across attempts via upsert", async () => {
    // `items.max_stack` defaults to 1, which is a real cap: this stacking
    // fixture wants the unlimited-merge path, so the cap is explicitly off.
    const s = await seed({ outputMaxStack: 0, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      const opts = { actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, };
      await withRandom(0, () => svc.attemptCraft(opts,),);
      await withRandom(0, () => svc.attemptCraft(opts,),);
      expect(await stockOf(s.db, s.actorId, "Ingot",),).toBe(2,);
      // Both attempts were recorded, not just the stock movement.
      const attempts = await svc.listAttempts(s.actorId, s.worldId,);
      expect(attempts.length,).toBe(2,);
      expect(attempts.map((a,) => a.status),).toEqual([
        CraftingAttemptStatus.Success,
        CraftingAttemptStatus.Success,
      ],);
    } finally {
      await s.db.destroy();
    }
  });

  test("exact-quantity consumption deletes the inventory row", async () => {
    const s = await seed({ oreQuantity: 2, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      await withRandom(0, () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),);
      const rows = await s.db.selectFrom("actor_items",).select("id",)
        .where("actor_id", "=", s.actorId,).where("name", "=", "Ore",)
        .execute();

      expect(rows,).toEqual([],);
    } finally {
      await s.db.destroy();
    }
  });

  test("unknown recipe throws", async () => {
    const s = await seed();
    try {
      const svc = new CraftingProcessService(s.db,);
      await expect(
        svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: uid(), },),
      ).rejects.toThrow(/Recipe not found/,);
    } finally {
      await s.db.destroy();
    }
  });

  test("insufficient materials throws and rolls back (no attempt recorded)", async () => {
    const s = await seed({ oreQuantity: 1, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      await expect(
        withRandom(0, () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),),
      ).rejects.toThrow(/Insufficient Ore: need 2/,);

      expect(await svc.listAttempts(s.actorId, s.worldId,),).toEqual([],);
      expect(await stockOf(s.db, s.actorId, "Ore",),).toBe(1,);
    } finally {
      await s.db.destroy();
    }
  });

  test("same-world profession row applies bonuses", async () => {
    const s = await seed({ baseSuccessChance: 0, },);
    try {
      const now = new Date().toISOString();
      await insertProfessions(s.db, s.actorId, "smithing", now, now, {
        world_id: s.worldId,
        level: 100,
      },);

      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      // Grandmaster +20% success turns a 0-chance roll into a success.
      expect(result.status,).toBe(CraftingAttemptStatus.Success,);
      expect(result.professionBonuses,).toMatchObject({ success: 0.2, },);
    } finally {
      await s.db.destroy();
    }
  });

  test("other-world profession row is ignored (world-scoped lookup)", async () => {
    const s = await seed({ baseSuccessChance: 0, },);
    try {
      // Sibling world must exist for the FK; the Grandmaster row lives there.
      const otherWorld = uid();
      await insertWorlds(s.db, s.userId, "Other World", { id: otherWorld, } as never,);
      const now = new Date().toISOString();
      await insertProfessions(s.db, s.actorId, "smithing", now, now, {
        world_id: otherWorld,
        level: 100,
      },);

      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0.99,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      // The sibling world's Grandmaster row must not leak bonuses here.
      expect(result.status,).toBe(CraftingAttemptStatus.Failure,);
      expect(result.professionBonuses,).toBeUndefined();
    } finally {
      await s.db.destroy();
    }
  });

  test("successful craft grants tier-scaled profession XP in the same trx", async () => {
    const s = await seed();
    try {
      const now = new Date().toISOString();
      const profId = await insertProfessions(s.db, s.actorId, "smithing", now, now, {
        world_id: s.worldId,
        level: 1,
        experience: 0,
      },);

      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      // Tier-1 recipe: 10 XP on success; result carries the XP receipt.
      expect(result.status,).toBe(CraftingAttemptStatus.Success,);
      expect(result.professionXp?.xpGained,).toBe(10,);
      expect(result.professionXp?.professionId,).toBe(profId,);
      expect(result.professionXp?.leveledUp,).toBe(false,);
      const row = await s.db.selectFrom("professions",).selectAll()
        .where("id", "=", profId,).executeTakeFirst();

      expect(row?.experience,).toBe(10,);
      const stored = await svc.getAttempt(result.attemptId,);
      expect(stored?.experienceGained,).toBe(10,);
    } finally {
      await s.db.destroy();
    }
  });

  test("failed craft grants half XP (rounded down)", async () => {
    const s = await seed({ baseSuccessChance: 0, },);
    try {
      const now = new Date().toISOString();
      const profId = await insertProfessions(s.db, s.actorId, "smithing", now, now, {
        world_id: s.worldId,
        level: 1,
        experience: 0,
      },);

      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0.99,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      expect(result.status,).toBe(CraftingAttemptStatus.Failure,);
      expect(result.professionXp?.xpGained,).toBe(5,);
      const row = await s.db.selectFrom("professions",).selectAll()
        .where("id", "=", profId,).executeTakeFirst();

      expect(row?.experience,).toBe(5,);
    } finally {
      await s.db.destroy();
    }
  });

  test("craft without a profession row grants no XP and stays quiet", async () => {
    const s = await seed();
    try {
      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      expect(result.status,).toBe(CraftingAttemptStatus.Success,);
      expect(result.professionXp,).toBeUndefined();
      const stored = await svc.getAttempt(result.attemptId,);
      expect(stored?.experienceGained,).toBe(0,);
    } finally {
      await s.db.destroy();
    }
  });

  test("XP crossing the level boundary levels the profession up", async () => {
    const s = await seed();
    try {
      const now = new Date().toISOString();
      const profId = await insertProfessions(s.db, s.actorId, "smithing", now, now, {
        world_id: s.worldId,
        level: 1,
        experience: 95,
      },);

      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      // 95 + 10 = 105 crosses the 100-XP boundary: level 2.
      expect(result.professionXp?.leveledUp,).toBe(true,);
      expect(result.professionXp?.newLevel,).toBe(2,);
      const row = await s.db.selectFrom("professions",).selectAll()
        .where("id", "=", profId,).executeTakeFirst();

      expect(row?.level,).toBe(2,);
      expect(row?.experience,).toBe(105,);
    } finally {
      await s.db.destroy();
    }
  });
});

describe("attemptCraft with stations", () => {
  /** Seed a recipe requiring an anvil plus a matching active instance. */
  async function seedWithStation(overrides: {
    instanceActive?: number;
    defType?: CraftingStationType;
    materialSavingChance?: number;
  } = {},): Promise<Seed & { stationInstanceId: string }> {
    const s = await seed({
      baseSuccessChance: 0,
      stationTypeRequired: CraftingStationType.Anvil,
      // Station fixtures only assert refund/save behaviour; keep the ore
      // stack unlimited so refunds merge back into the consumed row.
      materialMaxStack: 0,
    },);

    const now = new Date().toISOString();
    const defId = uid();
    await insertCraftingStationDefs(s.db, s.worldId, "Anvil", CraftingStationType.Anvil, now, now, {
      id: defId,
      station_type: overrides.defType ?? CraftingStationType.Anvil,
      material_saving_chance: overrides.materialSavingChance ?? 0,
    } as never,);

    const stationInstanceId = uid();
    await insertCraftingStationInstances(s.db, defId, s.worldId, 100, now, now, {
      id: stationInstanceId,
      is_active: overrides.instanceActive ?? 1,
    } as never,);

    return { ...s, stationInstanceId, };
  }

  test("station required but none provided throws", async () => {
    const s = await seed({ stationTypeRequired: CraftingStationType.Anvil, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      await expect(
        svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      ).rejects.toThrow(/Station required but none provided/,);
    } finally {
      await s.db.destroy();
    }
  });

  test("unknown station instance throws", async () => {
    const s = await seed({ stationTypeRequired: CraftingStationType.Anvil, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      await expect(
        svc.attemptCraft({
          actorId: s.actorId,
          worldId: s.worldId,
          recipeId: s.recipeId,
          stationInstanceId: uid(),
        },),
      ).rejects.toThrow(/Station not found/,);
    } finally {
      await s.db.destroy();
    }
  });

  test("inactive station throws", async () => {
    const s = await seedWithStation({ instanceActive: 0, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      await expect(
        svc.attemptCraft({
          actorId: s.actorId,
          worldId: s.worldId,
          recipeId: s.recipeId,
          stationInstanceId: s.stationInstanceId,
        },),
      ).rejects.toThrow(/Station is not active/,);
    } finally {
      await s.db.destroy();
    }
  });

  test("station type mismatch throws", async () => {
    const s = await seedWithStation({ defType: CraftingStationType.Forge, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      await expect(
        svc.attemptCraft({
          actorId: s.actorId,
          worldId: s.worldId,
          recipeId: s.recipeId,
          stationInstanceId: s.stationInstanceId,
        },),
      ).rejects.toThrow(/Station type mismatch: need anvil/,);
    } finally {
      await s.db.destroy();
    }
  });

  test("failed craft at a saving station refunds half materials", async () => {
    const s = await seedWithStation({ materialSavingChance: 1, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(0, () =>
        svc.attemptCraft({
          actorId: s.actorId,
          worldId: s.worldId,
          recipeId: s.recipeId,
          stationInstanceId: s.stationInstanceId,
        },),);

      expect(result.status,).toBe(CraftingAttemptStatus.Failure,);
      expect(result.materialsSaved,).toEqual([{ itemId: s.materialItemId, quantity: 1, },],);
      // 10 - 2 consumed + 1 refunded.
      expect(await stockOf(s.db, s.actorId, "Ore",),).toBe(9,);
    } finally {
      await s.db.destroy();
    }
  });
});

describe("getAttempt / listAttempts", () => {
  test("getAttempt maps the row and returns null when missing", async () => {
    const s = await seed();
    try {
      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      const stored = await svc.getAttempt(result.attemptId,);
      expect(stored,).toMatchObject({
        id: result.attemptId,
        actorId: s.actorId,
        worldId: s.worldId,
        recipeId: s.recipeId,
        stationInstanceId: null,
        status: CraftingAttemptStatus.Success,
        qualityAchieved: 1,
        outputItemId: s.outputItemId,
        outputQuantity: 1,
        experienceGained: 0,
        skillIncrease: 0,
        bonusEffects: "{}",
      },);

      expect(typeof stored?.createdAt,).toBe("string",);
      expect(await svc.getAttempt(uid(),),).toBeNull();
    } finally {
      await s.db.destroy();
    }
  });

  test("listAttempts filters by actor and world, newest first", async () => {
    const s = await seed();
    try {
      const svc = new CraftingProcessService(s.db,);
      const otherActor = uid();
      const otherWorld = uid();
      await insertCraftingAttempts(
        s.db,
        s.actorId,
        s.worldId,
        s.recipeId,
        CraftingAttemptStatus.Success,
        "2026-01-01T00:00:00.000Z",
        {
          materials_used: "[]",
        } as never,
      );

      await insertCraftingAttempts(
        s.db,
        s.actorId,
        s.worldId,
        s.recipeId,
        CraftingAttemptStatus.Failure,
        "2026-06-01T00:00:00.000Z",
        {
          materials_used: "[]",
        } as never,
      );

      await insertActors(s.db, "Other", { id: otherActor, user_id: null, } as never,);
      await insertCraftingAttempts(
        s.db,
        otherActor,
        s.worldId,
        s.recipeId,
        CraftingAttemptStatus.Success,
        "2026-03-01T00:00:00.000Z",
        {
          materials_used: "[]",
        } as never,
      );

      await insertWorlds(s.db, s.userId, "Other World", { id: otherWorld, } as never,);
      await insertCraftingAttempts(
        s.db,
        s.actorId,
        otherWorld,
        s.recipeId,
        CraftingAttemptStatus.Success,
        "2026-04-01T00:00:00.000Z",
        {
          materials_used: "[]",
        } as never,
      );

      const rows = await svc.listAttempts(s.actorId, s.worldId,);
      expect(rows.map((r,) => r.createdAt),).toEqual([
        "2026-06-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
      ],);

      expect(rows[0]?.materialsUsed,).toEqual([],);
    } finally {
      await s.db.destroy();
    }
  });
});

test("a pending material definition cannot be consumed as a crafting material", async () => {
  const s = await seed({ oreQuantity: 10, },);
  const pendingId = uid();
  await insertItems(s.db, s.worldId, "Ore", "consumable", { id: pendingId, } as never,);
  const now = new Date().toISOString();
  const pendingRecipeId = uid();
  await s.db.insertInto("crafting_recipes",).values({
    id: pendingRecipeId,
    world_id: s.worldId,
    name: "Phantom Smelt",
    description: null,
    discipline: "smithing",
    tier: 1,
    level_required: 1,
    output_item_id: s.outputItemId,
    output_quantity: 1,
    crafting_time_seconds: 1,
    base_success_chance: 1,
    base_quality_min: 1,
    base_quality_max: 10,
    perfect_threshold: 100,
    station_type_required: null,
    discovered_by_default: 1,
    tags: "[]",
    created_at: now,
    updated_at: now,
  },).execute();

  await s.db.insertInto("crafting_recipe_materials",).values({
    id: uid(),
    recipe_id: pendingRecipeId,
    item_id: pendingId,
    quantity: 2,
    slot_type: "required",
    quality_requirement: null,
    bonus_effect: null,
    sort_order: 1,
    created_at: now,
  },).execute();

  const svc = new CraftingProcessService(s.db,);
  // The actor holds approved "Ore" stock, but the recipe's material
  // definition is pending — its def must not resolve for consumption.
  await expect(
    withRandom(0, () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: pendingRecipeId, },),),
  ).rejects.toThrow(/Item not found/,);

  // The approved recipe still crafts with the same stock.
  await expect(
    withRandom(0, () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),),
  ).resolves.toBeDefined();

  await s.db.destroy();
});

describe("craft output grant (definition-keyed)", () => {
  /** Read every inventory row named `name` for the actor, oldest first. */
  async function rowsOf(db: Kysely<DB>, actorId: string, name: string,) {
    return await db.selectFrom("actor_items",).selectAll()
      .where("actor_id", "=", actorId,).where("name", "=", name,)
      .orderBy("created_at", "asc",)
      .execute();
  }

  test("success grants a row linked to the output definition", async () => {
    const s = await seed();
    try {
      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      expect(result.outputItemId,).toBe(s.outputItemId,);
      const rows = await rowsOf(s.db, s.actorId, "Ingot",);
      expect(rows.length,).toBe(1,);
      expect(rows[0]!.item_id,).toBe(s.outputItemId,);
      expect(rows[0]!.quantity,).toBe(1,);
      expect(rows[0]!.item_type,).toBe("material",);
    } finally {
      await s.db.destroy();
    }
  });

  test("overflow splits into rows of at most max_stack", async () => {
    const s = await seed({ outputQuantity: 7, outputMaxStack: 3, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      const rows = await rowsOf(s.db, s.actorId, "Ingot",);
      expect(rows.map((r,) => r.quantity),).toEqual([3, 3, 1,],);
      expect(rows.every((r,) => r.item_id === s.outputItemId),).toBe(true,);
    } finally {
      await s.db.destroy();
    }
  });

  test("grant skips a full existing row and preserves the granted quantity across rows", async () => {
    const s = await seed({ outputQuantity: 4, outputMaxStack: 3, },);
    try {
      // Oldest linked row is already at the cap: headroom 0, so the grant
      // must spill into fresh rows, never exceed the cap and never lose qty.
      await s.db.insertInto("actor_items",).values({
        id: uid(),
        actor_id: s.actorId,
        item_id: s.outputItemId,
        name: "Ingot",
        description: null,
        item_type: "material",
        quantity: 3,
        value: 0,
        weight: 0,
        equipped: EquipState.Unequipped,
      },).execute();

      const svc = new CraftingProcessService(s.db,);
      await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      const rows = await rowsOf(s.db, s.actorId, "Ingot",);
      expect(rows.length,).toBe(3,);
      expect(rows.map((r,) => r.quantity),).toEqual([3, 3, 1,],);
      expect(rows.reduce((sum, r,) => sum + r.quantity, 0,),).toBe(7,);
      expect(rows.every((r,) => r.item_id === s.outputItemId),).toBe(true,);
    } finally {
      await s.db.destroy();
    }
  });

  test("unique output never merges", async () => {
    const s = await seed({ outputStackable: StackableState.Unique, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      const opts = { actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, };
      await withRandom(0, () => svc.attemptCraft(opts,),);
      await withRandom(0, () => svc.attemptCraft(opts,),);

      const rows = await rowsOf(s.db, s.actorId, "Ingot",);
      expect(rows.length,).toBe(2,);
      expect(rows.map((r,) => r.quantity),).toEqual([1, 1,],);
    } finally {
      await s.db.destroy();
    }
  });

  test("a zero cap is unlimited and merges into one row", async () => {
    const s = await seed({ outputMaxStack: 0, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      const opts = { actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, };
      await withRandom(0, () => svc.attemptCraft(opts,),);
      await withRandom(0, () => svc.attemptCraft(opts,),);

      const rows = await rowsOf(s.db, s.actorId, "Ingot",);
      expect(rows.length,).toBe(1,);
      expect(rows[0]!.quantity,).toBe(2,);
    } finally {
      await s.db.destroy();
    }
  });

  test("two definitions sharing a name produce separate stacks", async () => {
    const s = await seed();
    try {
      const otherDefId = uid();
      await insertItems(s.db, s.worldId, "Ingot", "material", {
        id: otherDefId,
        approved_at: new Date().toISOString(),
      } as never,);

      const now = new Date().toISOString();
      const otherRecipeId = uid();
      await s.db.insertInto("crafting_recipes",).values({
        id: otherRecipeId,
        world_id: s.worldId,
        name: "Smelt Ingot II",
        description: null,
        discipline: "smithing",
        tier: 1,
        level_required: 1,
        output_item_id: otherDefId,
        output_quantity: 1,
        crafting_time_seconds: 1,
        base_success_chance: 1,
        base_quality_min: 1,
        base_quality_max: 10,
        perfect_threshold: 100,
        station_type_required: null,
        discovered_by_default: 1,
        tags: "[]",
        created_at: now,
        updated_at: now,
      },).execute();

      await s.db.insertInto("crafting_recipe_materials",).values({
        id: uid(),
        recipe_id: otherRecipeId,
        item_id: s.materialItemId,
        quantity: 2,
        slot_type: "required",
        quality_requirement: null,
        bonus_effect: null,
        sort_order: 1,
        created_at: now,
      },).execute();

      // Stock for the second craft's materials.
      await insertActorItems(s.db, s.actorId, "Ore", "consumable", {
        quantity: 10,
      } as never,);

      const svc = new CraftingProcessService(s.db,);
      await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: otherRecipeId, },),
      );

      const rows = await rowsOf(s.db, s.actorId, "Ingot",);
      expect(rows.map((r,) => r.item_id).sort(),).toEqual(
        [s.outputItemId, otherDefId,].sort(),
      );

      expect(rows.map((r,) => r.quantity),).toEqual([1, 1,],);
    } finally {
      await s.db.destroy();
    }
  });

  test("a pending output definition still grants", async () => {
    const s = await seed({ outputApproved: false, },);
    try {
      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0,
        () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
      );

      expect(result.status,).toBe(CraftingAttemptStatus.Success,);
      const rows = await rowsOf(s.db, s.actorId, "Ingot",);
      expect(rows.length,).toBe(1,);
      expect(rows[0]!.item_id,).toBe(s.outputItemId,);
      expect(rows[0]!.quantity,).toBe(1,);
    } finally {
      await s.db.destroy();
    }
  });

  test("material saves are linked and capped", async () => {
    // Success chance 0 + a required station so the craft fails and the
    // station material-saving path (not the output grant) runs.
    const s = await seed({
      oreQuantity: 9,
      materialQuantity: 9,
      materialMaxStack: 2,
      baseSuccessChance: 0,
      stationTypeRequired: CraftingStationType.Anvil,
    },);

    try {
      const now = new Date().toISOString();
      const defId = uid();
      await insertCraftingStationDefs(s.db, s.worldId, "Anvil", CraftingStationType.Anvil, now, now, {
        id: defId,
        material_saving_chance: 1,
      } as never,);

      const stationInstanceId = uid();
      await insertCraftingStationInstances(s.db, defId, s.worldId, 100, now, now, {
        id: stationInstanceId,
      } as never,);

      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(
        0.99,
        () =>
          svc.attemptCraft({
            actorId: s.actorId,
            worldId: s.worldId,
            recipeId: s.recipeId,
            stationInstanceId,
          },),
      );

      expect(result.status,).toBe(CraftingAttemptStatus.Failure,);
      expect(result.materialsSaved,).toEqual([{ itemId: s.materialItemId, quantity: 4, },],);
      const rows = await rowsOf(s.db, s.actorId, "Ore",);
      expect(rows.map((r,) => r.quantity),).toEqual([2, 2,],);
      expect(rows.every((r,) => r.item_id === s.materialItemId),).toBe(true,);
    } finally {
      await s.db.destroy();
    }
  });

  test("a failing attempt insert rolls the grant back", async () => {
    const s = await seed();
    try {
      // Injected failure: the attempt insert aborts after the grant ran,
      // proving grant + attempt share one transaction.
      await sql`CREATE TRIGGER fail_attempt BEFORE INSERT ON crafting_attempts
        BEGIN SELECT RAISE(ABORT, 'injected'); END`.execute(s.db,);

      const svc = new CraftingProcessService(s.db,);
      await expect(
        withRandom(
          0,
          () => svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: s.recipeId, },),
        ),
      ).rejects.toThrow(/injected/,);

      const rows = await rowsOf(s.db, s.actorId, "Ingot",);
      expect(rows.length,).toBe(0,);
      expect(await stockOf(s.db, s.actorId, "Ore",),).toBe(10,);
      expect(await svc.listAttempts(s.actorId, s.worldId,),).toEqual([],);
    } finally {
      await s.db.destroy();
    }
  });
});

describe("attemptCraft world scoping", () => {
  /** Insert a recipe row owned by `worldId` pointing at `outputItemId`. */
  async function insertRecipe(
    db: Kysely<DB>,
    worldId: string,
    outputItemId: string,
    overrides: { stationTypeRequired?: CraftingStationType | null; materialItemId?: string } = {},
  ): Promise<string> {
    const recipeId = uid();
    const now = new Date().toISOString();
    await db.insertInto("crafting_recipes",).values({
      id: recipeId,
      world_id: worldId,
      name: "Foreign Recipe",
      description: null,
      discipline: "smithing",
      tier: 1,
      level_required: 1,
      output_item_id: outputItemId,
      output_quantity: 1,
      crafting_time_seconds: 1,
      base_success_chance: 1,
      base_quality_min: 1,
      base_quality_max: 10,
      perfect_threshold: 100,
      station_type_required: overrides.stationTypeRequired ?? null,
      discovered_by_default: 1,
      tags: "[]",
      created_at: now,
      updated_at: now,
    },).execute();

    if (overrides.materialItemId) {
      await db.insertInto("crafting_recipe_materials",).values({
        id: uid(),
        recipe_id: recipeId,
        item_id: overrides.materialItemId,
        quantity: 2,
        slot_type: "required",
        quality_requirement: null,
        bonus_effect: null,
        sort_order: 1,
        created_at: now,
      },).execute();
    }

    return recipeId;
  }

  test("rejects a recipe id belonging to another world", async () => {
    const s = await seed();
    try {
      const foreignWorldId = uid();
      await insertWorlds(s.db, s.userId, "Foreign World", { id: foreignWorldId, } as never,);
      const foreignRecipeId = await insertRecipe(s.db, foreignWorldId, s.outputItemId,);
      const svc = new CraftingProcessService(s.db,);

      await expect(
        svc.attemptCraft({ actorId: s.actorId, worldId: s.worldId, recipeId: foreignRecipeId, },),
      ).rejects.toThrow(/Recipe not found/,);

      await expect(
        svc.attemptCraft({ actorId: s.actorId, worldId: foreignWorldId, recipeId: s.recipeId, },),
      ).rejects.toThrow(/Recipe not found/,);
    } finally {
      await s.db.destroy();
    }
  });

  test("rejects a station instance belonging to another world", async () => {
    const s = await seed({ stationTypeRequired: CraftingStationType.Anvil, },);
    try {
      const foreignWorldId = uid();
      await insertWorlds(s.db, s.userId, "Foreign World", { id: foreignWorldId, } as never,);
      const now = new Date().toISOString();
      const defId = uid();
      await insertCraftingStationDefs(s.db, foreignWorldId, "Foreign Anvil", CraftingStationType.Anvil, now, now, {
        id: defId,
      } as never,);

      const foreignStationId = uid();
      await insertCraftingStationInstances(s.db, defId, foreignWorldId, 100, now, now, {
        id: foreignStationId,
        is_active: 1,
      } as never,);

      const svc = new CraftingProcessService(s.db,);
      await expect(
        svc.attemptCraft({
          actorId: s.actorId,
          worldId: s.worldId,
          recipeId: s.recipeId,
          stationInstanceId: foreignStationId,
        },),
      ).rejects.toThrow(/Station not found/,);
    } finally {
      await s.db.destroy();
    }
  });

  test("rejects a material item definition belonging to another world", async () => {
    const s = await seed();
    try {
      const foreignWorldId = uid();
      await insertWorlds(s.db, s.userId, "Foreign World", { id: foreignWorldId, } as never,);
      const foreignItemId = uid();
      await insertItems(s.db, foreignWorldId, "Foreign Ore", "consumable", {
        id: foreignItemId,
        approved_at: new Date().toISOString(),
      } as never,);

      const foreignMatRecipeId = await insertRecipe(s.db, s.worldId, s.outputItemId, {
        materialItemId: foreignItemId,
      },);

      const svc = new CraftingProcessService(s.db,);
      await expect(
        withRandom(0, () =>
          svc.attemptCraft({
            actorId: s.actorId,
            worldId: s.worldId,
            recipeId: foreignMatRecipeId,
          },),),
      ).rejects.toThrow(/Item not found/,);
    } finally {
      await s.db.destroy();
    }
  });

  test("does not grant an output item definition belonging to another world", async () => {
    const s = await seed();
    try {
      const foreignWorldId = uid();
      await insertWorlds(s.db, s.userId, "Foreign World", { id: foreignWorldId, } as never,);
      const foreignOutputId = uid();
      await insertItems(s.db, foreignWorldId, "Ingot", "material", {
        id: foreignOutputId,
        stackable: StackableState.Stackable,
        approved_at: new Date().toISOString(),
      } as never,);

      const foreignOutputRecipeId = await insertRecipe(s.db, s.worldId, foreignOutputId, {
        materialItemId: s.materialItemId,
      },);

      const svc = new CraftingProcessService(s.db,);
      const result = await withRandom(0, () =>
        svc.attemptCraft({
          actorId: s.actorId,
          worldId: s.worldId,
          recipeId: foreignOutputRecipeId,
        },),);

      expect(result.outputItemId,).toBeNull();
      expect(await stockOf(s.db, s.actorId, "Ingot",),).toBe(0,);
    } finally {
      await s.db.destroy();
    }
  });
});
