// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { RelationshipsService, } from "../../../characters/services/relationships-service";
import { createTestActors, } from "../../../characters/services/test-helpers";
import type { DB, } from "../../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import { computeTrustModifier, } from "./memories-trust";

describe("computeTrustModifier", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeAll(async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await createTestActors(db, "trust-viewer",);
    await createTestActors(db, "trust-a",);
    await createTestActors(db, "trust-b",);
    await createTestActors(db, "trust-c",);
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  test("returns 0 when there are no other participants or no relationships", async () => {
    expect(await computeTrustModifier(db, "trust-viewer", [], null,),).toBe(0,);
    expect(await computeTrustModifier(db, "trust-viewer", ["trust-viewer",], null,),).toBe(0,);
    expect(await computeTrustModifier(db, "trust-viewer", ["trust-c",], null,),).toBe(0,);
  });

  test("averages trust across participants with relationships and ignores the viewer", async () => {
    const service = RelationshipsService(db,);
    await service.createRelationship({
      actorId: "trust-viewer",
      targetActorId: "trust-a",
      relationshipType: "friend",
      trust: 60,
    },);

    await service.createRelationship({
      actorId: "trust-viewer",
      targetActorId: "trust-b",
      relationshipType: "ally",
      trust: 100,
    },);

    const modifier = await computeTrustModifier(
      db,
      "trust-viewer",
      ["trust-viewer", "trust-a", "trust-b", "trust-c",],
      null,
    );

    expect(modifier,).toBeCloseTo(0.8, 6,);
  });
});
