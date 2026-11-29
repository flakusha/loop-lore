// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for POST /api/v1/admin/instances/sweep-owner: auth gates, dry-run
 * default, applied mode + audit, rejections. Per-test in-memory DB.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../config/schema";
import { GenerationStatus, } from "../../db/enums";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  readOwnerSweepAudit,
  readSweepSnapshot,
  seedOwnerSweepFixture,
  SWEEP_TARGET,
} from "../../test-utils/owner-sweep-fixture";
import { type OwnerSweepRouteOpts, ownerSweepRoutes, } from "./owner-sweep";

const URL_PATH = "http://localhost/api/v1/admin/instances/sweep-owner";
const SELF = "this-instance";

function makeApp(db: TestDb["db"], userRole: string | null, selfSlug: string | null = SELF,) {
  const app = new Elysia({ name: "test-owner-sweep", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  const opts: OwnerSweepRouteOpts = {
    database: db,
    config: {} as Config,
    resolveSelfSlug: () => selfSlug,
  };

  return app.use(ownerSweepRoutes(opts, "/api/v1",),);
}

function post(body: Record<string, unknown>,) {
  return new Request(URL_PATH, {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

const ONE_EACH = {
  generation_attempts: 1,
  request_results: 1,
  scenario_fragments: 1,
  generation_jobs: 1,
  background_jobs: 1,
  harness_queue_turns: 1,
};

describe("admin owner sweep route", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  test("returns 401 for anonymous and 403 for non-admin", async () => {
    await seedOwnerSweepFixture(fixture.db,);
    const db = fixture.db;
    const before = await readSweepSnapshot(db,);
    const body = { ownerSlug: SWEEP_TARGET, dryRun: false, };

    expect((await makeApp(db, null,).handle(post(body,),)).status,).toBe(401,);
    expect((await makeApp(db, "user",).handle(post(body,),)).status,).toBe(403,);
    expect(await readSweepSnapshot(db,),).toEqual(before,);
    expect(await readOwnerSweepAudit(db,),).toHaveLength(0,);
  });

  test("is a dry-run by default: counts only, no writes, no audit", async () => {
    const db = fixture.db;
    await seedOwnerSweepFixture(db,);
    const before = await readSweepSnapshot(db,);

    const res = await makeApp(db, "admin",).handle(post({ ownerSlug: SWEEP_TARGET, },),);

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, applied: false, targetSlug: SWEEP_TARGET, counts: ONE_EACH, },);
    expect(await readSweepSnapshot(db,),).toEqual(before,);
    expect(await readOwnerSweepAudit(db,),).toHaveLength(0,);
  });

  test("dryRun: false applies the sweep and writes one audit row", async () => {
    const db = fixture.db;
    const ids = await seedOwnerSweepFixture(db,);

    const res = await makeApp(db, "admin",).handle(post({ ownerSlug: SWEEP_TARGET, dryRun: false, },),);

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, applied: true, targetSlug: SWEEP_TARGET, counts: ONE_EACH, },);
    const attempt = await db.selectFrom("generation_attempts",).selectAll().where("id", "=", ids.attempt,)
      .executeTakeFirstOrThrow();

    expect(attempt.status,).toBe(GenerationStatus.Failed,);
    const audit = await readOwnerSweepAudit(db,);
    expect(audit,).toHaveLength(1,);
    expect(audit[0]?.user_id,).toBe("test-user-admin",);
  });

  test("rejects an invalid slug with 400 and the own slug with 409", async () => {
    const db = fixture.db;
    await seedOwnerSweepFixture(db,);
    const before = await readSweepSnapshot(db,);

    const invalid = await makeApp(db, "admin",).handle(post({ ownerSlug: "a/b", dryRun: false, },),);
    expect(invalid.status,).toBe(400,);
    const invalidBody: { rejection: string } = await invalid.json();
    expect(invalidBody.rejection,).toBe("invalid_slug",);

    const own = await makeApp(db, "admin",).handle(post({ ownerSlug: SELF, dryRun: false, },),);
    expect(own.status,).toBe(409,);
    const ownBody: { rejection: string } = await own.json();
    expect(ownBody.rejection,).toBe("own_slug",);

    const empty = await makeApp(db, "admin",).handle(post({ ownerSlug: "", },),);
    // Schema rejection (minLength) answers 422 before the handler runs.
    expect(empty.status,).toBe(422,);

    expect(await readSweepSnapshot(db,),).toEqual(before,);
    expect(await readOwnerSweepAudit(db,),).toHaveLength(0,);
  });
});
