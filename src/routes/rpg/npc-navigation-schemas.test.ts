// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for `findInvalidPatternTarget` in `src/routes/rpg/npc-navigation-schemas.ts`.
 *
 * Contract (fail closed): every patrol waypoint must be a location in
 * `worldId`; a follow target must be another actor with a movement state
 * (npc_states row) in `worldId`. Unknown and cross-world ids are rejected
 * with a field-level error naming the offending field; valid or absent
 * config yields null. `config.patrolRoute` is checked before
 * `config.followTargetId`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertLocations,
  insertNpcStates,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { findInvalidPatternTarget, } from "./npc-navigation-schemas";

let db: Kysely<DB>;
let ownerId: string;
let worldId: string;
let otherWorldId: string;
let actorId: string;
let followerStateActorId: string;
let locationA: string;
let locationB: string;

beforeAll(() => {
  createLogger({ level: "error", },);
},);

beforeEach(async () => {
  ({ db, } = await createTestDb());
  ownerId = uid();
  await insertUsers(db, `user-${ownerId}`, "Owner", { id: ownerId, } as never,);
  await insertActors(db, "The NPC", { id: actorId = uid(), owner_id: ownerId, } as never,);
  await insertActors(db, "Followable NPC", { id: followerStateActorId = uid(), owner_id: ownerId, } as never,);
  worldId = uid();
  await insertWorlds(db, ownerId, "Pattern World", { id: worldId, } as never,);
  otherWorldId = uid();
  await insertWorlds(db, ownerId, "Other World", { id: otherWorldId, } as never,);
  locationA = await insertLocations(db, worldId, "Market", { id: uid(), },);
  locationB = await insertLocations(db, worldId, "Harbor", { id: uid(), },);
  // A movement state only in this world; a second actor exists without one.
  await insertNpcStates(db, followerStateActorId, worldId,);
  // Foreign npc_state row in the other world for cross-world follow checks.
  await insertNpcStates(db, actorId, otherWorldId,);
},);

afterEach(async () => {
  await db.destroy();
},);

describe("findInvalidPatternTarget", () => {
  test("returns null for an absent config", async () => {
    expect(await findInvalidPatternTarget(db, actorId, worldId,),).toBeNull();
  });

  test("returns null for an empty config object", async () => {
    expect(await findInvalidPatternTarget(db, actorId, worldId, {},),).toBeNull();
  });

  test("returns null when every patrol waypoint is a location in the world", async () => {
    expect(
      await findInvalidPatternTarget(db, actorId, worldId, { patrolRoute: [locationA, locationB,], },),
    ).toBeNull();
  });

  test("accepts an empty patrolRoute array (no waypoints to check)", async () => {
    expect(await findInvalidPatternTarget(db, actorId, worldId, { patrolRoute: [], },),).toBeNull();
  });

  test("rejects a patrolRoute naming an unknown location id", async () => {
    const err = await findInvalidPatternTarget(db, actorId, worldId, { patrolRoute: ["no-such-place",], },);
    expect(err,).toEqual({
      field: "config.patrolRoute",
      message: "not locations in this world: no-such-place",
    },);
  });

  test("reports only the unknown ids and keeps the known ones unmentioned", async () => {
    const err = await findInvalidPatternTarget(db, actorId, worldId, {
      patrolRoute: [locationA, "ghost", locationB, "phantom",],
    },);

    expect(err?.field,).toBe("config.patrolRoute",);
    expect(err?.message,).toBe("not locations in this world: ghost, phantom",);
  });

  test("rejects a cross-world location id", async () => {
    const foreign = await insertLocations(db, otherWorldId, "Foreign Gate", { id: uid(), },);
    const err = await findInvalidPatternTarget(db, actorId, worldId, { patrolRoute: [foreign,], },);
    expect(err?.field,).toBe("config.patrolRoute",);
    expect(err?.message,).toContain(foreign,);
  });

  test("patrolRoute is validated before followTargetId", async () => {
    const err = await findInvalidPatternTarget(db, actorId, worldId, {
      patrolRoute: ["ghost",],
      followTargetId: actorId,
    },);

    expect(err?.field,).toBe("config.patrolRoute",);
  });

  test("rejects a follow target equal to the NPC itself", async () => {
    const err = await findInvalidPatternTarget(db, actorId, worldId, { followTargetId: actorId, },);
    expect(err,).toEqual({ field: "config.followTargetId", message: "an NPC cannot follow itself", },);
  });

  test("accepts a follow target with a movement state in the world", async () => {
    expect(
      await findInvalidPatternTarget(db, actorId, worldId, { followTargetId: followerStateActorId, },),
    ).toBeNull();
  });

  test("rejects a follow target with no movement state anywhere", async () => {
    const stranger = uid();
    await insertActors(db, "Stateless", { id: stranger, owner_id: ownerId, } as never,);
    const err = await findInvalidPatternTarget(db, actorId, worldId, { followTargetId: stranger, },);
    expect(err,).toEqual({ field: "config.followTargetId", message: "not an actor in this world", },);
  });

  test("rejects a follow target whose only movement state is in another world", async () => {
    const localActor = uid();
    await insertActors(db, "Foreign Only", { id: localActor, owner_id: ownerId, } as never,);
    await insertNpcStates(db, localActor, otherWorldId,);
    const err = await findInvalidPatternTarget(db, actorId, worldId, { followTargetId: localActor, },);
    expect(err?.field,).toBe("config.followTargetId",);
    expect(err?.message,).toBe("not an actor in this world",);
  });
});
