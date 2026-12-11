// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the operator owner sweep: dry-run counts, exact scope, terminal
 * parity with the boot sweeps, guards, audit and idempotency. Each test owns
 * a per-test in-memory DB.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { GenerationStatus, HarnessQueueErrorCode, HarnessQueueTurnStatus, } from "../db/enums";
import { FragmentStatus, SceneStatus, } from "../db/enums-generation";
import type { DB, } from "../db/schema";
import type { Logger, } from "../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  readOwnerSweepAudit,
  readSweepSnapshot,
  seedOwnerSweepFixture,
  SWEEP_SIBLING,
  SWEEP_TARGET,
} from "../test-utils/owner-sweep-fixture";
import { jsonParseOr, } from "../utils";
import {
  isValidOwnerSlug,
  OWNER_SLUG_MAX_LENGTH,
  OWNER_SWEEP_AUDIT_ACTION,
  type OwnerSweepCounts,
  runOwnerSweep,
  writeOwnerSweepAudit,
} from "./operator-sweep";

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

const ONE_EACH: OwnerSweepCounts = {
  generation_attempts: 1,
  request_results: 1,
  scenario_fragments: 1,
  generation_jobs: 1,
  background_jobs: 1,
  harness_queue_turns: 1,
};

const ZEROS: OwnerSweepCounts = {
  generation_attempts: 0,
  request_results: 0,
  scenario_fragments: 0,
  generation_jobs: 0,
  background_jobs: 0,
  harness_queue_turns: 0,
};

describe("runOwnerSweep", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  const run = (options: {
    targetSlug?: string;
    selfSlug?: string | null;
    mode: "preview" | "apply";
  },) =>
    runOwnerSweep({
      database: db,
      logger: makeLogger(),
      targetSlug: options.targetSlug ?? SWEEP_TARGET,
      selfSlug: options.selfSlug === undefined ? "this-instance" : options.selfSlug,
      mode: options.mode === "apply" ? { mode: "apply", actor: "admin-1", } : { mode: "preview", },
    },);

  test("preview returns per-store counts and writes nothing", async () => {
    const ids = await seedOwnerSweepFixture(db,);
    const before = await readSweepSnapshot(db,);

    const outcome = await run({ mode: "preview", },);

    expect(outcome,).toEqual({ ok: true, applied: false, counts: ONE_EACH, },);
    expect(await readSweepSnapshot(db,),).toEqual(before,);
    expect(await readOwnerSweepAudit(db,),).toHaveLength(0,);
    expect(ids.turn,).toBeTruthy();
  });

  test("apply drives only the target's rows to the boot-terminal state", async () => {
    const ids = await seedOwnerSweepFixture(db,);

    const outcome = await run({ mode: "apply", },);

    expect(outcome,).toEqual({ ok: true, applied: true, counts: ONE_EACH, },);

    const attempt = await db.selectFrom("generation_attempts",).selectAll().where("id", "=", ids.attempt,)
      .executeTakeFirstOrThrow();

    expect({ status: attempt.status, error: attempt.error_message, },).toEqual({
      status: GenerationStatus.Failed,
      error: "restart_interrupted",
    },);

    const request = await db.selectFrom("request_results",).selectAll().where("id", "=", ids.request,)
      .executeTakeFirstOrThrow();

    expect({ status: request.status, error: request.error, completed: request.completed_at, },).toMatchObject({
      status: "failed",
      error: "restart_interrupted",
    },);

    const fragment = await db.selectFrom("scenario_fragments",).selectAll().where("id", "=", ids.fragment,)
      .executeTakeFirstOrThrow();

    const scene = await db.selectFrom("scenario_scenes",).selectAll().where("id", "=", fragment.scene_id,)
      .executeTakeFirstOrThrow();

    expect({ status: fragment.status, error: fragment.error, scene: scene.status, },).toEqual({
      status: FragmentStatus.Failed,
      error: "restart_interrupted",
      scene: SceneStatus.Failed,
    },);

    const job = await db.selectFrom("generation_jobs",).selectAll().where("id", "=", ids.job,)
      .executeTakeFirstOrThrow();

    expect({ status: job.status, error: job.error_message, },).toEqual({
      status: "failed",
      error: "restart_interrupted",
    },);

    expect(await db.selectFrom("background_jobs",).select("id",).where("id", "=", ids.journaled,).execute(),)
      .toHaveLength(0,);

    const turn = await db.selectFrom("harness_queue_turns",).selectAll().where("id", "=", ids.turn,)
      .executeTakeFirstOrThrow();

    expect({ status: turn.status, code: turn.error_code, finished: turn.finished_at, },).toMatchObject({
      status: HarnessQueueTurnStatus.Failed,
      code: HarnessQueueErrorCode.Interrupted,
    },);

    expect(turn.finished_at,).not.toBeNull();

    // The live sibling's and the ownerless rows are untouched in every store.
    const untouched = await readSweepSnapshot(db,);
    for (const rows of Object.values(untouched,)) {
      const foreign = rows.filter((row,) => row.owner_slug !== SWEEP_TARGET);
      expect(foreign,).toHaveLength(2,);
      expect(foreign.map((row,) => row.owner_slug),).toEqual(expect.arrayContaining([SWEEP_SIBLING, null,],),);
    }

    const audit = await readOwnerSweepAudit(db,);
    expect(audit,).toHaveLength(1,);
    expect(audit[0]?.user_id,).toBe("admin-1",);
    expect(audit[0]?.entity_id,).toBe(SWEEP_TARGET,);
    expect(jsonParseOr<unknown>(audit[0]?.meta ?? "{}", null,),).toEqual({
      targetSlug: SWEEP_TARGET,
      counts: ONE_EACH,
    },);
  });

  test("a second applied run is a no-op", async () => {
    await seedOwnerSweepFixture(db,);
    await run({ mode: "apply", },);
    const afterFirst = await readSweepSnapshot(db,);

    const second = await run({ mode: "apply", },);

    expect(second,).toEqual({ ok: true, applied: true, counts: ZEROS, },);
    expect(await readSweepSnapshot(db,),).toEqual(afterFirst,);
    // Each applied run leaves its own audit row, a zero one included.
    expect(await readOwnerSweepAudit(db,),).toHaveLength(2,);
  });

  test("an audit-write failure rolls the whole apply back", async () => {
    const ids = await seedOwnerSweepFixture(db,);
    fixture.sqlite.run("DROP TABLE log_entries",);
    const before = await readSweepSnapshot(db,);

    await expect(run({ mode: "apply", },),).rejects.toThrow();

    // No partial mutation: every store keeps its pre-sweep state.
    expect(await readSweepSnapshot(db,),).toEqual(before,);
    expect(
      await db.selectFrom("harness_queue_turns",).select("status",).where("id", "=", ids.turn,)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: HarnessQueueTurnStatus.Running, },);
  });

  test("an unknown slug previews and applies as all zeros with no audit row on preview", async () => {
    await seedOwnerSweepFixture(db,);

    expect(await run({ targetSlug: "never-existed", mode: "preview", },),).toEqual({
      ok: true,
      applied: false,
      counts: ZEROS,
    },);

    expect(await readOwnerSweepAudit(db,),).toHaveLength(0,);
    expect(await run({ targetSlug: "never-existed", mode: "apply", },),).toEqual({
      ok: true,
      applied: true,
      counts: ZEROS,
    },);
  });

  test("refuses the calling instance's own slug without touching anything", async () => {
    await seedOwnerSweepFixture(db,);
    const before = await readSweepSnapshot(db,);

    expect(await run({ selfSlug: SWEEP_TARGET, mode: "apply", },),).toEqual({ ok: false, rejection: "own_slug", },);
    expect(await readSweepSnapshot(db,),).toEqual(before,);
    expect(await readOwnerSweepAudit(db,),).toHaveLength(0,);
  });

  test("refuses an invalid slug", async () => {
    for (const slug of ["", " ", "a/b", "..", ".", "x".repeat(OWNER_SLUG_MAX_LENGTH + 1,),]) {
      expect(isValidOwnerSlug(slug,),).toBe(false,);
      expect(await run({ targetSlug: slug, mode: "apply", },),).toEqual({ ok: false, rejection: "invalid_slug", },);
    }

    expect(isValidOwnerSlug("x".repeat(OWNER_SLUG_MAX_LENGTH,),),).toBe(true,);
    expect(await readOwnerSweepAudit(db,),).toHaveLength(0,);
    expect(OWNER_SWEEP_AUDIT_ACTION,).toBe("sweep-owner",);
  });

  test("writeOwnerSweepAudit writes one admin audit row naming actor, slug and counts", async () => {
    await writeOwnerSweepAudit({
      database: db,
      actor: "admin-7",
      targetSlug: SWEEP_TARGET,
      counts: ZEROS,
    },);

    const audit = await readOwnerSweepAudit(db,);
    expect(audit,).toHaveLength(1,);
    expect({
      user: audit[0]?.user_id,
      action: audit[0]?.action,
      event: audit[0]?.event_type,
      entity: audit[0]?.entity_type,
      entityId: audit[0]?.entity_id,
      module: audit[0]?.module,
    },).toEqual({
      user: "admin-7",
      action: "sweep-owner",
      event: "admin",
      entity: "instance",
      entityId: SWEEP_TARGET,
      module: "admin-owner-sweep",
    },);

    expect((audit[0]?.message ?? "").includes(`\"${SWEEP_TARGET}\"`,),).toBe(true,);
    const meta = jsonParseOr<{ targetSlug: string; counts: OwnerSweepCounts }>(audit[0]?.meta ?? "{}", {
      targetSlug: "",
      counts: ONE_EACH,
    },);

    expect(meta,).toEqual({ targetSlug: SWEEP_TARGET, counts: ZEROS, },);
  });
});
