// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * computeTrustModifier: average participant trust → [-1, 1] prompt modifier.
 * Integration tests drive a real test DB; stub tests observe the trust math,
 * viewer self-exclusion and clamping directly (no DB, no timers).
 */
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

type RelRow = {
  id: string;
  actor_id: string;
  target_actor_id: string;
  world_id: string | null;
  relationship_type: string;
  standing: number;
  trust: number;
  familiarity: number;
  is_bidirectional: number;
  metadata: string;
  created_at: string;
  updated_at: string;
};

const row = (actorId: string, targetId: string, trust: number,): RelRow => ({
  id: `${actorId}->${targetId}`,
  actor_id: actorId,
  target_actor_id: targetId,
  world_id: null,
  relationship_type: "friend",
  standing: 0,
  trust,
  familiarity: 0,
  is_bidirectional: 0,
  metadata: "{}",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

type Cond = [column: string, value: unknown,];

/**
 * Minimal Kysely select chain matching getRelationship's usage:
 * selectFrom().where()* → selectAll().executeTakeFirst().
 */
const stubDb = (
  rows: RelRow[],
  queries: { count: number },
): Kysely<DB> => {
  const chain = () => {
    const conds: Cond[] = [];
    const q = {
      where(column: string, _op: string, value: unknown,) {
        conds.push([column, value,],);
        return q;
      },
      selectAll() {
        return q;
      },
      async executeTakeFirst() {
        queries.count++;
        return rows.find((r,) => conds.every(([column, value,],) => r[column as keyof RelRow] === value));
      },
    };

    return q;
  };

  return {
    selectFrom: () => chain(),
  } as unknown as Kysely<DB>;
};

const viewer = "viewer-actor";

describe("computeTrustModifier (stub)", () => {
  test("no participants or no relationships yield the neutral 0 modifier", async () => {
    const queries = { count: 0, };
    const db = stubDb([row(viewer, "a", 80,),], queries,);
    await expect(computeTrustModifier(db, viewer, [], null,),).resolves.toBe(0,);
    await expect(
      computeTrustModifier(db, viewer, [viewer,], null,),
    ).resolves.toBe(0,);

    await expect(
      computeTrustModifier(db, viewer, ["stranger",], null,),
    ).resolves.toBe(0,);

    expect(queries.count,).toBe(1,);
  });

  test("the viewer is excluded from the average before any query", async () => {
    const queries = { count: 0, };
    const db = stubDb([row(viewer, "a", 50,),], queries,);
    await expect(
      computeTrustModifier(db, viewer, [viewer, "a",], null,),
    ).resolves.toBe(0.5,);

    expect(queries.count,).toBe(1,);
  });

  test("trust is averaged across participants and scaled to [-1, 1]", async () => {
    const queries = { count: 0, };
    const db = stubDb(
      [row(viewer, "a", 25,), row(viewer, "b", 75,), row(viewer, "c", 50,),],
      queries,
    );

    await expect(
      computeTrustModifier(db, viewer, ["a", "b", "c",], null,),
    ).resolves.toBe(0.5,);

    expect(queries.count,).toBe(3,);
  });

  test("the modifier is monotone across the trust range", async () => {
    const modifiers: number[] = [];
    for (const trust of [0, 25, 50, 75, 100,]) {
      const db = stubDb([row(viewer, "a", trust,),], { count: 0, },);
      modifiers.push(await computeTrustModifier(db, viewer, ["a",], null,),);
    }

    expect(modifiers,).toEqual([0, 0.25, 0.5, 0.75, 1,],);
    for (let i = 1; i < modifiers.length; i++) {
      expect(modifiers[i] ?? 0,).toBeGreaterThan(modifiers[i - 1] ?? 1,);
    }
  });

  test("out-of-range averages clamp to ±1", async () => {
    const over = stubDb([row(viewer, "a", 150,),], { count: 0, },);
    await expect(
      computeTrustModifier(over, viewer, ["a",], null,),
    ).resolves.toBe(1,);

    const under = stubDb([row(viewer, "a", -150,),], { count: 0, },);
    await expect(
      computeTrustModifier(under, viewer, ["a",], null,),
    ).resolves.toBe(-1,);
  });
});
