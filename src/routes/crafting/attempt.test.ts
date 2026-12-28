// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Crafting Attempt Routes tests (IS2).
 *
 * Mounts the attempt routes behind a stub auth middleware over a real test DB
 * and exercises: a successful craft (materials consumed → attempt recorded),
 * listing an actor's attempts, fetching one attempt, and actor-ownership
 * gating.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { CraftingProcessService, CraftValidationError, } from "../../rpg/crafting";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorItems,
  insertActors,
  insertItems,
  insertProfessions,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { craftingAttemptRoutes, } from "./attempt";

const mockDb = {} as any;

describe("craftingAttemptRoutes", () => {
  test("exports function", () => {
    expect(typeof craftingAttemptRoutes,).toBe("function",);
  });

  test("returns Elysia plugin", () => {
    const plugin = craftingAttemptRoutes({ database: mockDb, },);
    expect(plugin,).toBeDefined();
  });
});

describe("crafting attempt lifecycle", () => {
  let db: Kysely<DB>;
  let userId: string;
  let worldId: string;
  let actorId: string;
  let recipeId: string;
  let materialItemId: string;
  let outputItemId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();
    await insertUsers(
      db,
      `user-${userId}`,
      "Crafter Owner",
      { id: userId, role: "solo", status: "active", settings: "{}", } as never,
    );

    worldId = uid();
    await insertWorlds(db, userId, "Attempt World", { id: worldId, } as never,);
    actorId = uid();
    await insertActors(db, "Crafter", { id: actorId, user_id: userId, } as never,);
    materialItemId = uid();
    outputItemId = uid();
    await insertItems(
      db,
      worldId,
      "Ore",
      "consumable",
      { id: materialItemId, approved_at: new Date().toISOString(), } as never,
    );

    await insertItems(
      db,
      worldId,
      "Ingot",
      "material",
      { id: outputItemId, approved_at: new Date().toISOString(), } as never,
    );

    recipeId = uid();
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

    await db.insertInto("crafting_recipe_materials",).values({
      id: uid(),
      recipe_id: recipeId,
      item_id: materialItemId,
      quantity: 2,
      slot_type: "required",
      quality_requirement: null,
      bonus_effect: null,
      sort_order: 1,
      created_at: now,
    },).execute();

    // Actor owns 10 Ore so the craft can consume 2.
    await insertActorItems(db, actorId, "Ore", "consumable", { quantity: 10, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /**
   * @param actingUserId
   */
  function authedApp(actingUserId: string = userId,): Elysia {
    return new Elysia({ name: "test-attempt-auth", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: "user", }),)
      .use(craftingAttemptRoutes({ database: db, },),) as any;
  }

  /**
   * @param res
   */
  async function json(res: Response,) {
    return res.json() as unknown;
  }

  test("successful craft records an attempt and consumes materials", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/craft`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ actorId, recipeId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as {
      attemptId: string;
      status: string;
      quality: number;
      outputItemId: string | null;
      outputQuantity: number;
      materialsConsumed: { itemId: string; quantity: number }[];
    };

    expect(body.attemptId,).toBeString();
    expect(["pending", "success", "failure", "critical_success",],).toContain(body.status,);
    expect(typeof body.quality,).toBe("number",);
    expect(body.materialsConsumed.length,).toBeGreaterThan(0,);

    // Ore consumed: 10 → 8.
    const ore = await db.selectFrom("actor_items",)
      .select("quantity",)
      .where("actor_id", "=", actorId,)
      .where("name", "=", "Ore",)
      .executeTakeFirst();

    expect(ore?.quantity,).toBe(8,);
  });

  test("lists an actor's craft attempts", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/actors/${actorId}/craft-attempts`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { attempts: { id: string; recipeId: string }[] };
    expect(body.attempts.length,).toBeGreaterThanOrEqual(1,);
    expect(body.attempts[0]!.recipeId,).toBe(recipeId,);
  });

  test("gets a single craft attempt by id", async () => {
    const app = authedApp();
    const listRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/actors/${actorId}/craft-attempts`,),
    );

    const listBody = (await json(listRes,)) as { attempts: { id: string }[] };
    const attemptId = listBody.attempts[0]!.id;
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/craft-attempts/${attemptId}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { id: string };
    expect(body.id,).toBe(attemptId,);
  });

  test("rejects craft by a non-owner with 403", async () => {
    const strangerUser = uid();
    await insertUsers(
      db,
      `stranger-${strangerUser}`,
      "Stranger",
      { id: strangerUser, role: "solo", status: "active", settings: "{}", } as never,
    );

    const app = authedApp(strangerUser,);
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/craft`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ actorId, recipeId, },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("craft response carries profession XP fields when the actor holds the discipline", async () => {
    const now = new Date().toISOString();
    await insertProfessions(db, actorId, "smithing", now, now, {
      world_id: worldId,
      level: 1,
      experience: 0,
    },);

    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/craft`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ actorId, recipeId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      status: string;
      professionBonuses?: { success: number };
      professionXp?: { xpGained: number; newLevel: number; leveledUp: boolean };
    };

    // Tier-1 recipe on a 100%-chance seed: success grants 10 XP; the
    // optional response fields survive route validation.
    expect(body.professionXp?.xpGained,).toBe(10,);
    expect(body.professionXp?.newLevel,).toBe(1,);
    expect(body.professionXp?.leveledUp,).toBe(false,);
    expect(body.professionBonuses?.success,).toBe(0,);
  });

  test("rejects an attempt fetched under a mismatched world", async () => {
    const otherWorldId = uid();
    await insertWorlds(db, userId, "Other Attempt World", { id: otherWorldId, } as never,);

    const app = authedApp();
    const listRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/actors/${actorId}/craft-attempts`,),
    );

    const attemptId = ((await json(listRes,)) as { attempts: { id: string }[] }).attempts[0]!.id;
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${otherWorldId}/craft-attempts/${attemptId}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("missing recipe answers 404 with a static domain message, not 500", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/craft`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ actorId, recipeId: uid(), },),
      },),
    );

    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain("Recipe not found",);
    expect(body.error,).not.toContain("SELECT",);
    expect(body.error,).not.toContain("crafting_recipes",);
  });

  test("insufficient materials answers 400 with a domain message, not 500", async () => {
    const now = new Date().toISOString();
    const expensiveRecipeId = uid();
    await db.insertInto("crafting_recipes",).values({
      id: expensiveRecipeId,
      world_id: worldId,
      name: "Expensive Ingot",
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
      station_type_required: null,
      discovered_by_default: 1,
      tags: "[]",
      created_at: now,
      updated_at: now,
    },).execute();

    await db.insertInto("crafting_recipe_materials",).values({
      id: uid(),
      recipe_id: expensiveRecipeId,
      item_id: materialItemId,
      quantity: 999,
      slot_type: "required",
      quality_requirement: null,
      bonus_effect: null,
      sort_order: 1,
      created_at: now,
    },).execute();

    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/craft`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ actorId, recipeId: expensiveRecipeId, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain("Insufficient Ore",);
  });

  test("unexpected DB failures answer 500 with a static message", async () => {
    const throwingDb = new Proxy(db, {
      get(target, prop,) {
        if (prop === "selectFrom") {
          return (table: string,) => {
            if (table === "crafting_recipes") {
              throw new Error("database is locked: SELECT from crafting_recipes",);
            }

            return (target as any)[prop](table,);
          };
        }

        return Reflect.get(target, prop,);
      },
    },) as unknown as Kysely<DB>;

    const app = new Elysia({ name: "test-attempt-db-failure", },)
      .derive({ as: "scoped", }, () => ({ userId, userRole: "user", }),)
      .use(craftingAttemptRoutes({ database: throwingDb, },),) as unknown as Elysia;

    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/craft`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ actorId, recipeId, },),
      },),
    );

    expect(res.status,).toBe(500,);
    const body = await res.json() as { error: string };
    expect(body.error,).toBe("Internal server error",);
    expect(body.error,).not.toContain("database is locked",);
  });

  test("missing recipe throws CraftValidationError carrying a 404 status", async () => {
    const missingRecipeId = uid();
    let caught: unknown;
    try {
      await new CraftingProcessService(db,).attemptCraft({
        worldId,
        actorId,
        recipeId: missingRecipeId,
      },);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(CraftValidationError,);
    expect((caught as CraftValidationError).status,).toBe(404,);
    expect((caught as CraftValidationError).name,).toBe(CraftValidationError.name,);
    expect((caught as CraftValidationError).message,).toContain(missingRecipeId,);
  });
});
