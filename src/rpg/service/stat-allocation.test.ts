// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import {
  AllocationValidationError,
  getStatAllocation,
  putStatAllocation,
  validateAllocation,
} from "./stat-allocation.js";

describe("stat allocation service", () => {
  let db: Kysely<DB>;
  let userId: string;
  let worldId: string;
  let actorId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = crypto.randomUUID();
    await insertUsers(db, `alloc-user-${userId}`, "Alloc User", { id: userId, } as never,);
    worldId = await insertWorlds(db, userId, "Stat World", {
      requires_stats: 1,
      stat_point_budget: 27,
      stat_min: 8,
      stat_max: 15,
    },);

    actorId = await insertActors(db, "Alloc Actor",);
  },);

  test("put + get roundtrip", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const written = await putStatAllocation({ database: db, }, actorId, worldId, stats, ["fast_reflexes",], userId,);
    expect(written.traitIds,).toEqual(["fast_reflexes",],);
    const read = await getStatAllocation({ database: db, }, actorId,);
    expect(read?.stats,).toEqual(stats,);
  });

  test("rejects budget overflow", async () => {
    const over = { str: 15, dex: 15, con: 15, int: 15, wis: 15, cha: 15, };
    await expect(putStatAllocation({ database: db, }, actorId, worldId, over, [], userId,),).rejects.toBeInstanceOf(
      AllocationValidationError,
    );
  });

  test("rejects writes when requires_stats is 0", async () => {
    const noStatsWorld = await insertWorlds(db, userId, "No Stats World", {
      requires_stats: 0,
      stat_point_budget: 27,
      stat_min: 8,
      stat_max: 15,
    },);

    const noStatsActor = await insertActors(db, "No Stats Actor",);
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };

    let caught: unknown;
    try {
      await putStatAllocation({ database: db, }, noStatsActor, noStatsWorld, stats, [], userId,);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(AllocationValidationError,);
    expect((caught as AllocationValidationError).code,).toBe("stats_not_required",);
    expect(await getStatAllocation({ database: db, }, noStatsActor,),).toBeNull();
  });

  test("leaves pre-existing allocations untouched when requires_stats flips to 0", async () => {
    const flipWorld = await insertWorlds(db, userId, "Flip World", {
      requires_stats: 1,
      stat_point_budget: 27,
      stat_min: 8,
      stat_max: 15,
    },);

    const flipActor = await insertActors(db, "Flip Actor",);
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    await putStatAllocation({ database: db, }, flipActor, flipWorld, stats, [], userId,);
    await db.updateTable("worlds",).set({ requires_stats: 0, },).where("id", "=", flipWorld,).execute();

    await expect(putStatAllocation({ database: db, }, flipActor, flipWorld, stats, [], userId,),).rejects
      .toBeInstanceOf(
        AllocationValidationError,
      );

    const read = await getStatAllocation({ database: db, }, flipActor,);
    expect(read?.stats,).toEqual(stats,);
  });

  test("rejects unknown trait", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    await expect(putStatAllocation({ database: db, }, actorId, worldId, stats, ["nope",], userId,),).rejects.toThrow();
  });

  test("rejects out-of-scope trait", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    await expect(
      putStatAllocation({ database: db, }, actorId, worldId, stats, ["shadow_step",], userId,),
    ).rejects.toBeInstanceOf(AllocationValidationError,);
  });

  test("duplicate traitIds collapse", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const written = await putStatAllocation({ database: db, }, actorId, worldId, stats, [
      "fast_reflexes",
      "fast_reflexes",
    ], userId,);

    expect(written.traitIds,).toEqual(["fast_reflexes",],);
  });

  test("empty traitIds allowed", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const written = await putStatAllocation({ database: db, }, actorId, worldId, stats, [], userId,);
    expect(written.traitIds,).toEqual([],);
  });

  test("accepts custom world bounds below the standard table floor", async () => {
    const customWorld = await insertWorlds(db, userId, "Custom Bounds", {
      requires_stats: 1,
      stat_point_budget: 20,
      stat_min: 6,
      stat_max: 14,
    },);

    const customActor = await insertActors(db, "Custom Bounds Actor",);
    const stats = { str: 6, dex: 6, con: 6, int: 6, wis: 6, cha: 6, };
    const written = await putStatAllocation({ database: db, }, customActor, customWorld, stats, [], userId,);
    expect(written.stats,).toEqual(stats,);
  });

  test("get returns null when absent", async () => {
    expect(await getStatAllocation({ database: db, }, `missing-${crypto.randomUUID()}`,),).toBeNull();
  });

  test("validateAllocation accepts the standard array with a scoped trait", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    await expect(validateAllocation({ database: db, }, worldId, stats, ["fast_reflexes",],),).resolves.toBeUndefined();
  });

  test("validateAllocation accepts a spend of exactly the budget", async () => {
    // 15/14/13/12/10/8 costs 9+7+5+4+2+0 = 27 = budget
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    await expect(validateAllocation({ database: db, }, worldId, stats, [],),).resolves.toBeUndefined();
  });

  test("validateAllocation rejects an over-budget spend", async () => {
    // 15/14/13/12/11/8 costs 9+7+5+4+3+0 = 28 > 27
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 11, cha: 8, };
    const error = await validateAllocation({ database: db, }, worldId, stats, [],).catch(
      (caught: unknown,) => caught as AllocationValidationError,
    );

    expect(error,).toBeInstanceOf(AllocationValidationError,);
    expect(error.code,).toBe("budget",);
  });

  test("validateAllocation rejects a stat below the world minimum", async () => {
    const stats = { str: 7, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const error = await validateAllocation({ database: db, }, worldId, stats, [],).catch(
      (caught: unknown,) => caught as AllocationValidationError,
    );

    expect(error.code,).toBe("stat_range",);
  });

  test("validateAllocation rejects a stat above the world maximum", async () => {
    const stats = { str: 16, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const error = await validateAllocation({ database: db, }, worldId, stats, [],).catch(
      (caught: unknown,) => caught as AllocationValidationError,
    );

    expect(error.code,).toBe("stat_range",);
  });

  test("validateAllocation rejects an unknown world", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const error = await validateAllocation({ database: db, }, `missing-${crypto.randomUUID()}`, stats, [],).catch(
      (caught: unknown,) => caught as AllocationValidationError,
    );

    expect(error.code,).toBe("unknown_world",);
  });

  test("validateAllocation rejects worlds that do not require stats", async () => {
    const noStatsWorld = await insertWorlds(db, userId, "Validate No Stats World", {
      requires_stats: 0,
      stat_point_budget: 27,
      stat_min: 8,
      stat_max: 15,
    },);

    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const error = await validateAllocation({ database: db, }, noStatsWorld, stats, [],).catch(
      (caught: unknown,) => caught as AllocationValidationError,
    );

    expect(error.code,).toBe("stats_not_required",);
  });

  test("validateAllocation rejects an out-of-scope trait", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const error = await validateAllocation({ database: db, }, worldId, stats, ["shadow_step",],).catch(
      (caught: unknown,) => caught as AllocationValidationError,
    );

    expect(error.code,).toBe("trait_scope",);
  });

  test("validateAllocation rejects an unknown trait id", async () => {
    const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    const error = await validateAllocation({ database: db, }, worldId, stats, ["nope",],).catch(
      (caught: unknown,) => caught as AllocationValidationError,
    );

    expect(error.code,).toBe("unknown_trait",);
  });
});
