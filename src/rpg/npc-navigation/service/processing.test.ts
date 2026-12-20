// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for processMovementTick.
 * Real in-memory DB via createTestDb + insert-* helpers.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema.js";
import { createTestDb, } from "../../../test-utils/create-test-db.js";
import { installFakeLogger, } from "../../../test-utils/fake-logger.js";
import {
  insertActors,
  insertLocations,
  insertLocationStates,
  insertNpcStates,
  insertUsers,
  insertWorlds,
} from "../../../test-utils/insert-helpers.js";
import { uid, } from "../../../utils.js";
import { processMovementTick, } from "./processing.js";
import { updateMovementStateIfAt, } from "./state.js";
import { MovementPattern, } from "./types.js";

let db: Kysely<DB>;

async function makeWorld(name: string,) {
  const ownerId = uid();
  const worldId = uid();
  await insertUsers(db, "owner-" + ownerId, "Owner " + name, { id: ownerId, },);
  await insertWorlds(db, ownerId, name, { id: worldId, },);
  return { ownerId, worldId, };
}

async function makeLocation(worldId: string, name: string,) {
  const locationId = uid();
  await insertLocations(db, worldId, name, { id: locationId, },);
  await insertLocationStates(db, locationId, worldId,);
  return locationId;
}

/** Seed the stored connection graph for an NPC start location. */
async function connectLocations(fromId: string, toIds: string[],): Promise<void> {
  await db.updateTable("locations",)
    .set({ connections: JSON.stringify(toIds,), },)
    .where("id", "=", fromId,)
    .execute();
}

async function makeNpc(
  worldId: string,
  locationId: string | null,
  opts?: {
    movementPattern?: (typeof MovementPattern)[keyof typeof MovementPattern];
    patrolRoute?: string[];
    patrolIndex?: number;
    followTargetId?: string;
  },
) {
  const actorId = uid();
  await insertActors(db, "NPC " + actorId, {
    id: actorId,
    actor_type: "character",
  },);

  const schedule: Record<string, unknown> = {};
  if (opts?.movementPattern) { schedule.movementPattern = opts.movementPattern; }
  if (opts?.patrolRoute) { schedule.patrolRoute = opts.patrolRoute; }
  if (opts?.patrolIndex !== undefined) { schedule.patrolIndex = opts.patrolIndex; }
  if (opts?.followTargetId) { schedule.followTargetId = opts.followTargetId; }
  await insertNpcStates(db, actorId, worldId, {
    location_id: locationId,
    schedule: JSON.stringify(schedule,),
  },);

  return actorId;
}

/** Like makeNpc but with a caller-chosen actor id, so a test can force a
 *  known insertion order relative to actor_id sort order. */
async function makeNpcWithId(
  worldId: string,
  locationId: string,
  actorId: string,
  movementPattern: (typeof MovementPattern)[keyof typeof MovementPattern],
) {
  await insertActors(db, "NPC " + actorId, {
    id: actorId,
    actor_type: "character",
  },);

  await insertNpcStates(db, actorId, worldId, {
    location_id: locationId,
    schedule: JSON.stringify({ movementPattern, },),
  },);

  return actorId;
}

beforeEach(async () => {
  ({ db, } = await createTestDb());
},);

afterEach(async () => {
  await db.destroy();
},);

describe("processMovementTick", () => {
  test("world with zero NPCs returns empty array", async () => {
    const { worldId, } = await makeWorld("empty",);
    const results = await processMovementTick(db, worldId,);
    expect(results,).toEqual([],);
  });

  test("world with only Stationary NPCs returns empty array", async () => {
    const { worldId, } = await makeWorld("stationary-only",);
    const loc = await makeLocation(worldId, "square",);
    await makeNpc(worldId, loc, { movementPattern: MovementPattern.Stationary, },);
    const results = await processMovementTick(db, worldId,);
    expect(results,).toEqual([],);
  });

  test("malformed schedule JSON does not throw — treated as empty schedule", async () => {
    const { worldId, } = await makeWorld("malformed-schedule",);
    const loc = await makeLocation(worldId, "hall",);
    const actorId = uid();
    await insertActors(db, "Malformed", {
      id: actorId,
      actor_type: "character",
    },);

    await insertNpcStates(db, actorId, worldId, {
      location_id: loc,
      schedule: "not valid json {{{",
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toEqual([],);
  });

  test("patrol NPC with another location in the same world moves to that location", async () => {
    const { worldId, } = await makeWorld("patrol-world",);
    const locA = await makeLocation(worldId, "gate",);
    const locB = await makeLocation(worldId, "tower",);
    await connectLocations(locA, [locB,],);
    const actorId = await makeNpc(worldId, locA, {
      movementPattern: MovementPattern.Patrol,
      patrolRoute: [locA, locB,],
      patrolIndex: 0,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.actorId,).toBe(actorId,);
    expect(results[0]!.success,).toBe(true,);
    expect(results[0]!.fromLocationId,).toBe(locA,);
    expect(results[0]!.toLocationId,).toBe(locB,);
    expect(results[0]!.pattern,).toBe(MovementPattern.Patrol,);
  });

  test("cross-world isolation — NPCs in world A not processed when calling tick for world B", async () => {
    const { worldId: worldA, } = await makeWorld("world-a",);
    const { worldId: worldB, } = await makeWorld("world-b",);
    const locA = await makeLocation(worldA, "cafe",);
    const garden = await makeLocation(worldA, "garden",);
    const locB = await makeLocation(worldB, "pub",);
    await connectLocations(locA, [garden,],);
    await makeNpc(worldA, locA, { movementPattern: MovementPattern.Wander, },);
    await makeNpc(worldB, locB, { movementPattern: MovementPattern.Wander, },);
    const resultsA = await processMovementTick(db, worldA,);
    expect(resultsA,).toHaveLength(1,);
    expect(resultsA[0]!.actorId,).not.toBeNull();
  });

  test("wander NPC with no connected locations returns null", async () => {
    const { worldId, } = await makeWorld("wander-isolated",);
    const loc = await makeLocation(worldId, "nowhere",);
    await makeNpc(worldId, loc, { movementPattern: MovementPattern.Wander, },);
    const results = await processMovementTick(db, worldId,);
    expect(results,).toEqual([],);
  });

  test("wander NPC with connected locations moves to one of them", async () => {
    const { worldId, } = await makeWorld("wander-world",);
    const loc = await makeLocation(worldId, "crossroads",);
    const forest = await makeLocation(worldId, "forest",);
    const village = await makeLocation(worldId, "village",);
    await connectLocations(loc, [forest, village,],);
    const actorId = await makeNpc(worldId, loc, {
      movementPattern: MovementPattern.Wander,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.actorId,).toBe(actorId,);
    expect(results[0]!.success,).toBe(true,);
    expect(results[0]!.pattern,).toBe(MovementPattern.Wander,);
    expect(results[0]!.fromLocationId,).toBe(loc,);
    expect(results[0]!.toLocationId,).not.toBe(loc,);
  });

  test("injected rng pins the wander destination — the draw is not global", async () => {
    const { worldId, } = await makeWorld("rng-a",);
    const loc = await makeLocation(worldId, "crossroads",);
    const forest = await makeLocation(worldId, "forest",);
    const village = await makeLocation(worldId, "village",);
    await connectLocations(loc, [forest, village,],);
    const actorId = await makeNpc(worldId, loc, {
      movementPattern: MovementPattern.Wander,
    },);

    // rng()===0 always selects connection index 0, so two runs from
    // the same starting location must agree. A reintroduced
    // Math.random() draw in a leaf would break this.
    const first = await processMovementTick(db, worldId, { rng: () => 0, },);
    expect(first,).toHaveLength(1,);

    await db.updateTable("npc_states",).set({ location_id: loc, },)
      .where("actor_id", "=", actorId,)
      .where("world_id", "=", worldId,)
      .execute();

    const second = await processMovementTick(db, worldId, { rng: () => 0, },);

    expect(second[0]!.toLocationId,).toBe(first[0]!.toLocationId,);
  });

  test("injected rng selects a different destination when the draw differs", async () => {
    const { worldId, } = await makeWorld("rng-b",);
    const loc = await makeLocation(worldId, "crossroads",);
    const forest = await makeLocation(worldId, "forest",);
    const village = await makeLocation(worldId, "village",);
    await connectLocations(loc, [forest, village,],);
    const actorId = await makeNpc(worldId, loc, {
      movementPattern: MovementPattern.Wander,
    },);

    const low = await processMovementTick(db, worldId, { rng: () => 0, },);
    await db.updateTable("npc_states",).set({ location_id: loc, },)
      .where("actor_id", "=", actorId,)
      .where("world_id", "=", worldId,)
      .execute();

    const high = await processMovementTick(db, worldId, { rng: () => 0.99, },);

    expect(high[0]!.toLocationId,).not.toBe(low[0]!.toLocationId,);
  });

  test("injected nowMs pins lastMovedAt for a pinned tick", async () => {
    const { worldId, } = await makeWorld("now",);
    const loc = await makeLocation(worldId, "gate",);
    const forest = await makeLocation(worldId, "forest",);
    await connectLocations(loc, [forest,],);
    const actorId = await makeNpc(worldId, loc, {
      movementPattern: MovementPattern.Wander,
    },);

    const nowMs = 1_700_000_000_000;

    await processMovementTick(db, worldId, { rng: () => 0, nowMs, },);

    const row = await db
      .selectFrom("npc_states",)
      .where("actor_id", "=", actorId,)
      .where("world_id", "=", worldId,)
      .select(["schedule", "updated_at",],)
      .executeTakeFirstOrThrow();

    const schedule = JSON.parse(row.schedule,) as Record<string, unknown>;
    expect(schedule.lastMovedAt,).toBe(new Date(nowMs,).toISOString(),);
    expect(row.updated_at,).toBe(new Date(nowMs,).toISOString(),);
  });

  // Every wander/flee NPC draws from the ONE shared ctx.rng stream in
  // iteration order, so the NPC read order decides which draw lands on
  // which NPC. Without ORDER BY actor_id the plan SQLite picks can hand
  // back rows in a different order, and a seeded tick then moves a
  // different NPC to a different place. Actor ids below are inserted in
  // DESCENDING order so the unsorted read cannot agree by luck.
  test("iterates NPCs in actor_id order so a seeded stream maps draw to NPC stably", async () => {
    const { worldId, } = await makeWorld("draw-order",);
    const loc = await makeLocation(worldId, "plaza",);
    const north = await makeLocation(worldId, "north",);
    const south = await makeLocation(worldId, "south",);
    await connectLocations(loc, [north, south,],);

    // Two wanderers, one shared stream: first draw 0 -> index 0, second
    // draw 0.99 -> last index. Whichever NPC is iterated FIRST gets the
    // 0 draw. Assert it is the lower actor id.
    const draws = [0, 0.99,];
    let i = 0;
    const rng = () => draws[i++] ?? 0;

    // Insert high-id NPC first.
    const high = await makeNpcWithId(worldId, loc, "npc-b", MovementPattern.Wander,);
    const low = await makeNpcWithId(worldId, loc, "npc-a", MovementPattern.Wander,);

    const results = await processMovementTick(db, worldId, { rng, },);
    expect(results,).toHaveLength(2,);
    // results[0] is the first-iterated NPC; it must be npc-a.
    expect(results[0]!.actorId,).toBe(low,);
    expect(results[0]!.actorId,).not.toBe(high,);
  });

  test("follow NPC moves to target when target is at different location", async () => {
    const { worldId, } = await makeWorld("follow-success",);
    const locA = await makeLocation(worldId, "market",);
    const locB = await makeLocation(worldId, "plaza",);
    await connectLocations(locA, [locB,],);
    const targetId = await makeNpc(worldId, locB, {
      movementPattern: MovementPattern.Stationary,
    },);

    const followerId = await makeNpc(worldId, locA, {
      movementPattern: MovementPattern.Follow,
      followTargetId: targetId,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.actorId,).toBe(followerId,);
    expect(results[0]!.success,).toBe(true,);
    expect(results[0]!.fromLocationId,).toBe(locA,);
    expect(results[0]!.toLocationId,).toBe(locB,);
    expect(results[0]!.pattern,).toBe(MovementPattern.Follow,);
  });

  test("follow NPC with missing followTargetId returns null", async () => {
    const { worldId, } = await makeWorld("follow-no-target",);
    const loc = await makeLocation(worldId, "square",);
    await makeNpc(worldId, loc, {
      movementPattern: MovementPattern.Follow,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toEqual([],);
  });

  test("follow NPC already at target location returns null", async () => {
    const { worldId, } = await makeWorld("follow-same-loc",);
    const loc = await makeLocation(worldId, "market",);
    const targetId = await makeNpc(worldId, loc, {
      movementPattern: MovementPattern.Stationary,
    },);

    await makeNpc(worldId, loc, {
      movementPattern: MovementPattern.Follow,
      followTargetId: targetId,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toEqual([],);
  });

  test("flee NPC with connected locations moves to one of them", async () => {
    const { worldId, } = await makeWorld("flee-world",);
    const loc = await makeLocation(worldId, "bridge",);
    const cave = await makeLocation(worldId, "cave",);
    const tower = await makeLocation(worldId, "tower",);
    await connectLocations(loc, [cave, tower,],);
    const actorId = await makeNpc(worldId, loc, {
      movementPattern: MovementPattern.Flee,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.actorId,).toBe(actorId,);
    expect(results[0]!.success,).toBe(true,);
    expect(results[0]!.pattern,).toBe(MovementPattern.Flee,);
    expect(results[0]!.fromLocationId,).toBe(loc,);
    expect(results[0]!.toLocationId,).not.toBe(loc,);
  });

  test("patrol follows a multi-step path to a non-adjacent waypoint", async () => {
    const { worldId, } = await makeWorld("patrol-path",);
    const locA = await makeLocation(worldId, "start",);
    const mid = await makeLocation(worldId, "mid",);
    const locC = await makeLocation(worldId, "end",);
    await connectLocations(locA, [mid,],);
    await connectLocations(mid, [locC,],);
    const actorId = await makeNpc(worldId, locA, {
      movementPattern: MovementPattern.Patrol,
      patrolRoute: [locA, locC,],
      patrolIndex: 0,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.actorId,).toBe(actorId,);
    expect(results[0]!.success,).toBe(true,);
    expect(results[0]!.toLocationId,).toBe(locC,);

    const row = await db.selectFrom("npc_states",).select("location_id",)
      .where("actor_id", "=", actorId,).executeTakeFirstOrThrow();

    expect(row.location_id,).toBe(locC,);
  });

  test("an unreachable patrol waypoint is skipped and reported, not written", async () => {
    const { worldId, } = await makeWorld("patrol-unreachable",);
    const locA = await makeLocation(worldId, "start",);
    const locB = await makeLocation(worldId, "isolated",);
    const actorId = await makeNpc(worldId, locA, {
      movementPattern: MovementPattern.Patrol,
      patrolRoute: [locA, locB,],
      patrolIndex: 0,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.success,).toBe(false,);
    expect(results[0]!.errors.join(" ",),).toContain("unreachable",);

    const row = await db.selectFrom("npc_states",).select(["location_id", "schedule",],)
      .where("actor_id", "=", actorId,).executeTakeFirstOrThrow();

    expect(row.location_id,).toBe(locA,);
    expect((JSON.parse(row.schedule,) as { patrolIndex?: number }).patrolIndex,).toBe(1,);
  });

  test("an unplaced patrol NPC places at a same-world waypoint", async () => {
    const { worldId, } = await makeWorld("patrol-place",);
    const locB = await makeLocation(worldId, "tower",);
    const actorId = await makeNpc(worldId, null, {
      movementPattern: MovementPattern.Patrol,
      patrolRoute: [locB,],
      patrolIndex: 0,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.success,).toBe(true,);

    const row = await db.selectFrom("npc_states",).select("location_id",)
      .where("actor_id", "=", actorId,).executeTakeFirstOrThrow();

    expect(row.location_id,).toBe(locB,);
  });

  test("follow moves to a target reached over a multi-step path", async () => {
    const { worldId, } = await makeWorld("follow-path",);
    const locA = await makeLocation(worldId, "start",);
    const mid = await makeLocation(worldId, "mid",);
    const locC = await makeLocation(worldId, "target",);
    await connectLocations(locA, [mid,],);
    await connectLocations(mid, [locC,],);
    const targetId = await makeNpc(worldId, locC, {
      movementPattern: MovementPattern.Stationary,
    },);

    const followerId = await makeNpc(worldId, locA, {
      movementPattern: MovementPattern.Follow,
      followTargetId: targetId,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.actorId,).toBe(followerId,);
    expect(results[0]!.success,).toBe(true,);
    expect(results[0]!.toLocationId,).toBe(locC,);
  });

  test("an unreachable follow target is not written", async () => {
    const { worldId, } = await makeWorld("follow-unreachable",);
    const locA = await makeLocation(worldId, "start",);
    const locB = await makeLocation(worldId, "isolated",);
    const targetId = await makeNpc(worldId, locB, {
      movementPattern: MovementPattern.Stationary,
    },);

    const followerId = await makeNpc(worldId, locA, {
      movementPattern: MovementPattern.Follow,
      followTargetId: targetId,
    },);

    const results = await processMovementTick(db, worldId,);
    expect(results,).toHaveLength(1,);
    expect(results[0]!.actorId,).toBe(followerId,);
    expect(results[0]!.success,).toBe(false,);
    expect(results[0]!.errors.join(" ",),).toContain("unreachable",);

    const row = await db.selectFrom("npc_states",).select("location_id",)
      .where("actor_id", "=", followerId,).executeTakeFirstOrThrow();

    expect(row.location_id,).toBe(locA,);
  });

  test("conditional location write fails closed when the NPC moved between check and write", async () => {
    const { worldId, } = await makeWorld("cas-race",);
    const locA = await makeLocation(worldId, "start",);
    const locB = await makeLocation(worldId, "target",);
    const locX = await makeLocation(worldId, "elsewhere",);
    const actorId = await makeNpc(worldId, locA, { movementPattern: MovementPattern.Patrol, },);

    // A concurrent tick moves the NPC after the reachability check read locA.
    await db.updateTable("npc_states",).set({ location_id: locX, },)
      .where("actor_id", "=", actorId,)
      .where("world_id", "=", worldId,)
      .execute();

    const written = await updateMovementStateIfAt(
      db,
      actorId,
      worldId,
      {
        currentLocationId: locB,
        lastMovedAt: new Date(0,).toISOString(),
      },
      locA,
      0,
    );

    expect(written,).toBe(false,);
    const row = await db.selectFrom("npc_states",).select("location_id",)
      .where("actor_id", "=", actorId,).executeTakeFirstOrThrow();

    expect(row.location_id,).toBe(locX,);

    // The same write lands while the stored location still matches.
    const retried = await updateMovementStateIfAt(
      db,
      actorId,
      worldId,
      {
        currentLocationId: locB,
      },
      locX,
      0,
    );

    expect(retried,).toBe(true,);
    const after = await db.selectFrom("npc_states",).select("location_id",)
      .where("actor_id", "=", actorId,).executeTakeFirstOrThrow();

    expect(after.location_id,).toBe(locB,);
  });

  test("an unreachable patrol waypoint emits a warning", async () => {
    const { worldId, } = await makeWorld("patrol-warn",);
    const locA = await makeLocation(worldId, "start",);
    const locB = await makeLocation(worldId, "isolated",);
    await makeNpc(worldId, locA, {
      movementPattern: MovementPattern.Patrol,
      patrolRoute: [locA, locB,],
      patrolIndex: 0,
    },);

    const fake = installFakeLogger();
    try {
      await processMovementTick(db, worldId,);
    } finally {
      fake.restore();
    }

    const warned = fake.calls.some((call,) => call.level === "warn" && call.message.includes("unreachable",));
    expect(warned,).toBe(true,);
  });
});
