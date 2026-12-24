// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioral tests for `requireTraitActorAccess`: allowed owners and
 * admins, forbidden non-owners, unauthenticated callers, and missing rows.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { WorldTraitCategory, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertCharacterLocationTraits,
  insertCharacterWorldTraits,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { requireTraitActorAccess, } from "./world-location-traits-access";

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

describe("requireTraitActorAccess", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;
  let owner: string;
  let stranger: string;
  let actorId: string;
  let worldTraitId: string;
  let locationTraitId: string;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
    owner = uid();
    stranger = uid();
    await insertUsers(db, `user-${owner}`, "Owner", { id: owner, },);
    await insertUsers(db, `user-${stranger}`, "Stranger", { id: stranger, },);
    const worldId = uid();
    await insertWorlds(db, owner, "Trait World", { id: worldId, },);
    const locationId = uid();
    await insertLocations(db, worldId, "Trait Location", { id: locationId, },);
    actorId = uid();
    await insertActors(db, "Trait Actor", { id: actorId, owner_id: owner, },);
    worldTraitId = uid();
    await insertCharacterWorldTraits(
      db,
      actorId,
      worldId,
      WorldTraitCategory.Magical,
      "Mana-Rich",
      "high",
      TIMESTAMP,
      TIMESTAMP,
      { id: worldTraitId, },
    );

    locationTraitId = uid();
    await insertCharacterLocationTraits(
      db,
      actorId,
      locationId,
      "Haunted",
      "true",
      TIMESTAMP,
      TIMESTAMP,
      { id: locationTraitId, },
    );
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  test("allows the actor owner for a world trait and returns the caller id", async () => {
    const result = await requireTraitActorAccess(
      db,
      "character_world_traits",
      worldTraitId,
      { userId: owner, userRole: "user", },
    );

    expect(result,).toBe(owner,);
  });

  test("allows the actor owner for a location trait", async () => {
    const result = await requireTraitActorAccess(
      db,
      "character_location_traits",
      locationTraitId,
      { userId: owner, userRole: "user", },
    );

    expect(result,).toBe(owner,);
  });

  test("allows an admin override for another user's trait", async () => {
    const result = await requireTraitActorAccess(
      db,
      "character_world_traits",
      worldTraitId,
      { userId: stranger, userRole: "admin", },
    );

    expect(result,).toBe(stranger,);
  });

  test("denies a non-owner user with 403", async () => {
    const result = await requireTraitActorAccess(
      db,
      "character_location_traits",
      locationTraitId,
      { userId: stranger, userRole: "user", },
    );

    if (typeof result === "string") { throw new Error("expected a denial response",); }
    expect(result.status,).toBe(403,);
  });

  test("denies an unauthenticated caller with 401", async () => {
    const result = await requireTraitActorAccess(
      db,
      "character_world_traits",
      worldTraitId,
      { userRole: "user", },
    );

    if (typeof result === "string") { throw new Error("expected a denial response",); }
    expect(result.status,).toBe(401,);
  });

  test("answers 404 when the trait row does not exist", async () => {
    const result = await requireTraitActorAccess(
      db,
      "character_world_traits",
      uid(),
      { userId: owner, userRole: "user", },
    );

    if (typeof result === "string") { throw new Error("expected a 404 response",); }
    expect(result.status,).toBe(404,);
  });
});
