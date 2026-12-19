// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { configSchema, } from "../config/schema-class";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { recordJobSuccess, runCronCatchUp, } from "./catch-up";
import { defineJob, startScheduler, } from "./registry";
import type { CronHandle, CronJobDef, } from "./types";

const DAY1 = Date.UTC(2026, 5, 10, 10, 0, 0,);
const DAY1_LATER = Date.UTC(2026, 5, 10, 23, 0, 0,);
const DAY2 = Date.UTC(2026, 5, 11, 0, 1, 0,);
const logger = createLogger({ level: "fatal", },);

let db: Kysely<DB>;
let sqlite: { close(): void };

beforeEach(async () => {
  const ctx = await createTestDb();
  db = ctx.db;
  sqlite = ctx.sqlite;
},);

afterEach(async () => {
  await db.destroy();
  sqlite.close();
},);

function makeJob(
  name: string,
  onRun: () => void | Promise<void>,
  opts?: { catchUp?: boolean },
): CronJobDef {
  return defineJob({
    name,
    schedule: "0 3 * * *",
    enabled: true,
    catchUp: opts?.catchUp ?? true,
    run: async () => {
      await onRun();
    },
  },);
}

function runCatchUp(jobs: CronJobDef[], now: number,) {
  return runCronCatchUp({
    database: db,
    config: configSchema.defaults,
    logger,
    jobs,
    now,
  },);
}

describe("cron daily catch-up", () => {
  test("missed daily job runs once after restart and does not replay same day", async () => {
    let calls = 0;
    const job = makeJob("test.daily", () => {
      calls++;
    },);

    const first = await runCatchUp([job,], DAY1,);
    expect(first.ran,).toEqual(["test.daily",],);
    expect(calls,).toBe(1,);

    const sameDay = await runCatchUp([job,], DAY1_LATER,);
    expect(sameDay.skipped,).toEqual(["test.daily",],);
    expect(calls,).toBe(1,);

    const nextDay = await runCatchUp([job,], DAY2,);
    expect(nextDay.ran,).toEqual(["test.daily",],);
    expect(calls,).toBe(2,);
    const row = await db.selectFrom("cron_job_state",).select("last_success_at",).where("name", "=", "test.daily",)
      .executeTakeFirst();

    expect(row?.last_success_at,).toBe(new Date(DAY2,).toISOString(),);
  });

  test("concurrent boots claim the marker atomically so the job runs once", async () => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const job = makeJob("test.concurrent", async () => {
      calls++;
      started.resolve();
      await gate.promise;
    },);

    const first = runCatchUp([job,], DAY1,);
    await started.promise;
    const second = await runCatchUp([job,], DAY1,);
    expect(second.skipped,).toEqual(["test.concurrent",],);
    gate.resolve();
    expect((await first).ran,).toEqual(["test.concurrent",],);
    expect(calls,).toBe(1,);
  });

  test("failed catch-up keeps the previous success marker and runs on a later day", async () => {
    let calls = 0;
    let shouldFail = true;
    const job = makeJob("test.failure", () => {
      calls++;
      if (shouldFail) { throw new Error("boom",); }
    },);

    const failed = await runCatchUp([job,], DAY1,);
    expect(failed.failed,).toEqual(["test.failure",],);
    expect(calls,).toBe(1,);
    const sameDay = await runCatchUp([job,], DAY1_LATER,);
    expect(sameDay.skipped,).toEqual(["test.failure",],);
    expect(calls,).toBe(1,);

    shouldFail = false;
    const nextDay = await runCatchUp([job,], DAY2,);
    expect(nextDay.ran,).toEqual(["test.failure",],);
    expect(calls,).toBe(2,);
  });

  test("non-catch-up jobs are ignored", async () => {
    let calls = 0;
    const job = makeJob("test.regular", () => {
      calls++;
    }, { catchUp: false, },);

    const result = await runCatchUp([job,], DAY1,);
    expect(result,).toEqual({ ran: [], skipped: [], failed: [], },);
    expect(calls,).toBe(0,);
  });

  test("recordJobSuccess updates the durable marker and clears any claim", async () => {
    await recordJobSuccess(db, "test.manual", DAY1,);

    const row = await db.selectFrom("cron_job_state",).select(["last_success_at", "claimed_at",],)
      .where("name", "=", "test.manual",).executeTakeFirst();

    expect(row,).toEqual({ last_success_at: new Date(DAY1,).toISOString(), claimed_at: null, },);
  });

  test("normal scheduled run records last success so same-day catch-up skips", async () => {
    let calls = 0;
    const job = makeJob("test.scheduled", () => {
      calls++;
    },);

    const handle: CronHandle = {
      stop: () => handle,
      ref: () => handle,
      unref: () => handle,
    };

    const scheduler = startScheduler({
      database: db,
      config: configSchema.defaults,
      logger,
      jobs: [job,],
      cronImpl: () => handle,
    },);

    try {
      await scheduler.runOnce("test.scheduled",);
      expect(calls,).toBe(1,);
      // `runOnce` records the marker at the real current time; same-day catch-up
      // with that same current time must skip.
      const now = Date.now();
      const catchUp = await runCatchUp([job,], now,);
      expect(catchUp.skipped,).toEqual(["test.scheduled",],);
      expect(calls,).toBe(1,);
    } finally {
      scheduler.stop();
    }
  });
});
