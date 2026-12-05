// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-sweep checks of the exact owner scope and the preview mode: each sweep
 * selects the target slug only, its preview count equals what its applied
 * run changes, and the boot scope still fails own + ownerless rows.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { reconcileInterruptedRequests, } from "../async/restart-reconcile";
import { reconcileInterruptedJobs, } from "../characters/services/emotion-avatar-service/restart-reconcile";
import { GenerationStatus, } from "../db/enums";
import { FragmentStatus, } from "../db/enums-generation";
import type { DB, } from "../db/schema";
import { reconcileInterruptedAttempts, } from "../generation/cancellation-tracker/restart-reconcile";
import { reconcileInterruptedFragments, } from "../generation/ivss/restart-reconcile";
import type { Logger, } from "../logger";
import { listJournaledJobs, reconcileJournaledJobs, } from "../services/job-journal-recovery";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { seedOwnerSweepFixture, SWEEP_SIBLING, SWEEP_TARGET, } from "../test-utils/owner-sweep-fixture";

function makeLogger(): Logger {
  const stub = {
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    fatal: () => {},
    child: () => stub,
    addTransport: () => {},
    setBindings: () => {},
    setLevel: () => {},
    flush: async () => {},
  };

  return stub;
}

/** Column values of one store, keyed by row id. */
async function column(
  db: Kysely<DB>,
  table: "generation_attempts" | "request_results" | "generation_jobs" | "scenario_fragments",
  column: "status",
): Promise<Record<string, string>> {
  const rows = await db.selectFrom(table,).select(["id", column,] as const,).execute();
  return Object.fromEntries(rows.map((row,) => [row.id, row[column],]),);
}

describe("exact owner scope per sweep", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedOwnerSweepFixture(db,);
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  test("generation attempts: preview counts, apply fails, only the target", async () => {
    const before = await column(db, "generation_attempts", "status",);
    expect((await reconcileInterruptedAttempts(db, { ownerSlug: SWEEP_TARGET, mode: "preview", },)).interrupted,).toBe(
      1,
    );

    expect(await column(db, "generation_attempts", "status",),).toEqual(before,);

    expect((await reconcileInterruptedAttempts(db, { ownerSlug: SWEEP_TARGET, },)).interrupted,).toBe(1,);
    const after = await column(db, "generation_attempts", "status",);
    expect(new Set(Object.values(after,),),).toEqual(
      new Set([GenerationStatus.Failed, GenerationStatus.Processing,],),
    );

    // Boot scope is unchanged: own + ownerless rows fail, the other slug survives.
    expect((await reconcileInterruptedAttempts(db, { instanceSlug: SWEEP_SIBLING, },)).interrupted,).toBe(2,);
    expect(new Set(Object.values(await column(db, "generation_attempts", "status",),),),).toEqual(
      new Set([GenerationStatus.Failed,],),
    );
  });

  test("request results: preview counts, apply fails, only the target", async () => {
    expect((await reconcileInterruptedRequests(db, { ownerSlug: SWEEP_TARGET, mode: "preview", },)).interrupted,).toBe(
      1,
    );

    expect(Object.values(await column(db, "request_results", "status",),).every((s,) => s === "pending"),).toBe(true,);

    expect((await reconcileInterruptedRequests(db, { ownerSlug: SWEEP_TARGET, },)).interrupted,).toBe(1,);
    expect(Object.values(await column(db, "request_results", "status",),).sort(),).toEqual([
      "failed",
      "pending",
      "pending",
    ],);

    expect((await reconcileInterruptedRequests(db, { instanceSlug: SWEEP_SIBLING, },)).interrupted,).toBe(2,);
    expect(Object.values(await column(db, "request_results", "status",),),).toEqual(["failed", "failed", "failed",],);
  });

  test("emotion-avatar jobs: preview counts without touching the cache, apply fails", async () => {
    const preview = await reconcileInterruptedJobs(db, { ownerSlug: SWEEP_TARGET, mode: "preview", },);
    expect(preview,).toEqual({ interrupted: 1, cached: 0, },);

    expect((await reconcileInterruptedJobs(db, { ownerSlug: SWEEP_TARGET, },)).interrupted,).toBe(1,);
    expect(Object.values(await column(db, "generation_jobs", "status",),).sort(),).toEqual([
      "failed",
      "running",
      "running",
    ],);

    expect((await reconcileInterruptedJobs(db, { instanceSlug: SWEEP_SIBLING, },)).interrupted,).toBe(2,);
    expect(Object.values(await column(db, "generation_jobs", "status",),),).toEqual(["failed", "failed", "failed",],);
  });

  test("IVSS fragments: preview counts fragments and scenes, apply fails only the target", async () => {
    expect(
      await reconcileInterruptedFragments(db, { ownerSlug: SWEEP_TARGET, mode: "preview", provider: null, },),
    ).toEqual({ interrupted: 1, adopted: 0, scenesFailed: 1, },);

    expect(
      Object.values(await column(db, "scenario_fragments", "status",),).every((s,) => s === FragmentStatus.Running),
    ).toBe(true,);

    expect(
      await reconcileInterruptedFragments(db, { ownerSlug: SWEEP_TARGET, provider: null, },),
    ).toMatchObject({ interrupted: 1, adopted: 0, },);

    const fragmentStatuses = Object.values(await column(db, "scenario_fragments", "status",),).sort();
    expect(fragmentStatuses,).toEqual([FragmentStatus.Failed, FragmentStatus.Running, FragmentStatus.Running,],);

    const scenes = await db.selectFrom("scenario_scenes",).select("status",).execute();
    // Only the target's scene is failed; the sibling's and ownerless scenes keep rendering.
    expect(scenes.map((s,) => s.status),).toEqual(["failed", "rendering", "rendering",],);
  });

  test("journaled jobs: the exact scope lists and releases only the target", async () => {
    expect((await listJournaledJobs(db, { ownerSlug: SWEEP_TARGET, },)).length,).toBe(1,);

    const summary = await reconcileJournaledJobs({
      database: db,
      logger: makeLogger(),
      ownerSlug: SWEEP_TARGET,
      restore: { matting: () => "interrupted", },
    },);

    expect(summary,).toEqual({ resumed: 0, interrupted: 1, invalid: 0, },);
    const left = await db.selectFrom("background_jobs",).select("owner_slug",).execute();
    expect(left.map((row,) => row.owner_slug),).toEqual([SWEEP_SIBLING, null,],);
  });
});
