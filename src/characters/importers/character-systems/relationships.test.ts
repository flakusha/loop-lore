// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * importRelationships tests — a malformed relationships section must be
 * recorded in `result.errors` instead of throwing, and updates must persist
 * the bidirectional flag when the bundle provides it.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { createTestDb, } from "../../../test-utils/create-test-db";
import type { CharacterSystemsExport, } from "../../exporters/character-systems";
import { RelationshipsService, } from "../../services/relationships-service";
import { createTestActors, } from "../../services/test-helpers";
import { importRelationships, } from "./relationships";
import type { CharacterSystemsImportResult, } from "./types";

describe("importRelationships", () => {
  let db: Kysely<DB>;

  function emptyResult(): CharacterSystemsImportResult {
    return {
      traitsImported: 0,
      moodImported: false,
      relationshipsImported: 0,
      avatarsImported: 0,
      licensingImported: false,
      availabilityImported: false,
      worldSetupImported: false,
      errors: [],
    };
  }

  beforeAll(async () => {
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("records an error when relationships data is not an array", async () => {
    const { actorId, } = await createTestActors(db, "rel-import-bad-actor",);
    const result = emptyResult();

    await importRelationships(
      db,
      actorId,
      { nope: true, } as unknown as CharacterSystemsExport["relationships"],
      result,
    );

    expect(result.relationshipsImported,).toBe(0,);
    expect(result.errors,).toHaveLength(1,);
    expect(result.errors[0],).toContain("relationships",);
  });

  test("persists isBidirectional on update when the bundle provides it", async () => {
    const { actorId, } = await createTestActors(db, "rel-import-update-from",);
    const { actorId: targetId, } = await createTestActors(db, "rel-import-update-to",);
    const service = RelationshipsService(db,);
    await service.createRelationship({
      actorId,
      targetActorId: targetId,
      relationshipType: "friend",
    },);

    const result = emptyResult();
    await importRelationships(
      db,
      actorId,
      [{
        targetActorId: targetId,
        relationshipType: "ally",
        standing: 10,
        trust: 20,
        familiarity: 30,
        isBidirectional: true,
      },] as unknown as CharacterSystemsExport["relationships"],
      result,
    );

    expect(result.relationshipsImported,).toBe(1,);
    const row = await db.selectFrom("character_relationships",)
      .selectAll()
      .where("actor_id", "=", actorId,)
      .where("target_actor_id", "=", targetId,)
      .executeTakeFirstOrThrow();

    expect(row.is_bidirectional,).toBe(1,);
    expect(row.relationship_type,).toBe("ally",);
  });

  test("leaves isBidirectional unchanged when the bundle omits it", async () => {
    const { actorId, } = await createTestActors(db, "rel-import-keep-from",);
    const { actorId: targetId, } = await createTestActors(db, "rel-import-keep-to",);
    const service = RelationshipsService(db,);
    await service.createRelationship({
      actorId,
      targetActorId: targetId,
      relationshipType: "ally",
      isBidirectional: true,
    },);

    const result = emptyResult();
    await importRelationships(
      db,
      actorId,
      [{ targetActorId: targetId, relationshipType: "rival", },] as unknown as CharacterSystemsExport["relationships"],
      result,
    );

    expect(result.relationshipsImported,).toBe(1,);
    const row = await db.selectFrom("character_relationships",)
      .selectAll()
      .where("actor_id", "=", actorId,)
      .where("target_actor_id", "=", targetId,)
      .executeTakeFirstOrThrow();

    expect(row.is_bidirectional,).toBe(1,);
    expect(row.relationship_type,).toBe("rival",);
  });

  test("creates a relationship when none exists", async () => {
    const { actorId, } = await createTestActors(db, "rel-import-create-from",);
    const { actorId: targetId, } = await createTestActors(db, "rel-import-create-to",);
    const result = emptyResult();

    await importRelationships(
      db,
      actorId,
      [{
        targetActorId: targetId,
        relationshipType: "friend",
        standing: 5,
        trust: 6,
        familiarity: 7,
        isBidirectional: true,
      },] as unknown as CharacterSystemsExport["relationships"],
      result,
    );

    expect(result.relationshipsImported,).toBe(1,);
    const row = await db.selectFrom("character_relationships",)
      .selectAll()
      .where("actor_id", "=", actorId,)
      .where("target_actor_id", "=", targetId,)
      .executeTakeFirstOrThrow();

    expect(row.standing,).toBe(5,);
    expect(row.is_bidirectional,).toBe(1,);
  });

  test("records a per-entry error for a self-referential relationship", async () => {
    const { actorId, } = await createTestActors(db, "rel-import-self",);
    const result = emptyResult();

    await importRelationships(
      db,
      actorId,
      [{ targetActorId: actorId, relationshipType: "friend", },] as unknown as CharacterSystemsExport["relationships"],
      result,
    );

    expect(result.relationshipsImported,).toBe(0,);
    expect(result.errors,).toHaveLength(1,);
    expect(result.errors[0],).toContain("Failed to import relationship",);
  });
});
