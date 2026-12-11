// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route-level restart proof: a matting job that was in flight when the
 * process died polls back as terminal `failed` instead of 404.
 *
 * Resource contract: this block owns a per-test in-memory DB
 * (`createTestDb`/`destroyTestDb`), wires the module-level job journal in
 * `beforeEach` and unwires it in `afterEach`; unique ids only — the
 * process-global matting store is simulated post-restart by never holding
 * the journaled id in memory until the restore runs.
 */
import { mattingRoutes, } from "@loop-lore/assets/assets/matting-routes";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import { restoreMattingJob, } from "../generation/matting/job-recovery";
import { createJobJournal, getJobJournal, INTERRUPTED_BY_RESTART, setJobJournal, } from "../services/job-journal";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";

export * from "@loop-lore/assets/assets/matting-routes.test";

describe("GET /api/assets/:id/matte after a restart", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  function makeApp(): Elysia {
    const config = createConfigSchema().defaults as Config;
    return new Elysia()
      .derive(() => ({ userId: "user-restart", userRole: "user", }))
      .use(mattingRoutes({ database: fixture.db, config, },),) as unknown as Elysia;
  }

  test("a journaled in-flight job polls as failed after boot recovery", async () => {
    const job = {
      id: "mr-route-1",
      assetId: "asset-route-1",
      ownerId: "user-restart",
      providerName: "rembg-local",
      status: "running",
      previousStatus: "raw",
      startedAt: new Date().toISOString(),
    };

    // Journal the in-flight job the way the live store does — the job is NOT
    // in this process's memory, which is exactly the post-restart state.
    getJobJournal()!.put({ id: job.id, kind: "matting", ownerId: job.ownerId, status: job.status, payload: job, },);
    await getJobJournal()!.flush();
    const app = makeApp();

    // Old behaviour: before recovery the poll 404s.
    const before = await app.handle(new Request("http://localhost/api/assets/asset-route-1/matte",),);
    expect(before.status,).toBe(404,);

    await restoreMattingJob(job as never, { database: fixture.db, },);

    const res = await app.handle(new Request("http://localhost/api/assets/asset-route-1/matte",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { status: string; error?: string };
    expect(body.status,).toBe("failed",);
    expect(body.error,).toBe(INTERRUPTED_BY_RESTART,);
  });
});
