// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Config, } from "../config/schema";
import { configSchema, } from "../config/schema-class";
import type { Db, } from "../db";
import { featuresForOpts, } from "../features/surface";
import { createLogger, getLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { runCronCatchUp, } from "./catch-up";
import { isCatchUpStale, recordCatchUpSuccess, } from "./maintenance-marker";
import { defineJob, getScheduler, startScheduler, } from "./registry";
import type { CronFactory, CronHandle, CronJobDef, JobContext, } from "./types";

createLogger({ level: "fatal", },);

interface Captured {
  expression: string;
  callback: () => unknown;
  handle: { stopped: boolean; unrefed: boolean };
}

/** */
function makeFactory(captured: Captured[],): CronFactory {
  return (expression, callback,) => {
    const handle = { stopped: false, unrefed: false, };
    const entry: Captured = { expression, callback, handle, };
    captured.push(entry,);
    const cronHandle: CronHandle = {
      stop: () => {
        handle.stopped = true;
        return cronHandle;
      },
      ref: () => cronHandle,
      unref: () => {
        handle.unrefed = true;
        return cronHandle;
      },
    };

    return cronHandle;
  };
}

/** */
function makeDeps(overrides: {
  jobs?: CronJobDef[];
  cronImpl?: CronFactory;
  cronConfig?: Partial<Config["cron"]>;
} = {},):
  & { database: Db; config: Config; logger: ReturnType<typeof getLogger> }
  & Pick<typeof overrides, "jobs" | "cronImpl">
{
  const cronDefaults = configSchema.defaults.cron;
  const config = { ...configSchema.defaults, cron: { ...cronDefaults, ...overrides.cronConfig, }, };
  return {
    database: {} as Db,
    config,
    logger: getLogger(),
    ...(overrides.jobs ? { jobs: overrides.jobs, } : {}),
    ...(overrides.cronImpl ? { cronImpl: overrides.cronImpl, } : {}),
  };
}

describe("cron registry", () => {
  test("starts enabled jobs unrefed, skips disabled", () => {
    const captured: Captured[] = [];
    const scheduler = startScheduler(makeDeps({
      cronImpl: makeFactory(captured,),
      jobs: [
        defineJob({ name: "a.on", schedule: "@hourly", enabled: true, run: async () => "ok", },),
        defineJob({ name: "b.off", schedule: "@hourly", enabled: false, run: async () => "ok", },),
      ],
    },),);

    try {
      expect(captured.length,).toBe(1,);
      expect(captured[0]?.expression,).toBe("@hourly",);
      expect(captured[0]?.handle.unrefed,).toBe(true,);
      const status = scheduler.getStatus();
      expect(status.find((s,) => s.name === "a.on")?.enabled,).toBe(true,);
      expect(status.find((s,) => s.name === "b.off")?.enabled,).toBe(false,);
      expect(status.find((s,) => s.name === "a.on")?.nextRunAt,).not.toBeNull();
      expect(status.find((s,) => s.name === "b.off")?.nextRunAt,).toBeNull();
    } finally {
      scheduler.stop();
    }
  });

  test("runOnce executes, tracks status, and fires scheduled callbacks", async () => {
    const captured: Captured[] = [];
    const seen: string[] = [];
    const scheduler = startScheduler(makeDeps({
      cronImpl: makeFactory(captured,),
      jobs: [
        defineJob({
          name: "a.job",
          schedule: "@hourly",
          enabled: true,
          run: async () => {
            seen.push("ran",);
            return 42;
          },
        },),
      ],
    },),);

    try {
      const result = await scheduler.runOnce("a.job",);
      expect(result,).toBe(42,);
      await captured[0]?.callback();
      expect(seen.length,).toBe(2,);
      const [entry,] = scheduler.getStatus();
      expect(entry?.runCount,).toBe(2,);
      expect(entry?.lastRunAt,).not.toBeNull();
      expect(entry?.lastError,).toBeNull();
    } finally {
      scheduler.stop();
    }
  });

  test("runOnce failure records lastError and rethrows; fire-path swallows", async () => {
    const captured: Captured[] = [];
    const scheduler = startScheduler(makeDeps({
      cronImpl: makeFactory(captured,),
      jobs: [
        defineJob({
          name: "a.flaky",
          schedule: "@hourly",
          enabled: true,
          run: async () => {
            throw new Error("boom",);
          },
        },),
      ],
    },),);

    try {
      await expect(scheduler.runOnce("a.flaky",),).rejects.toThrow("boom",);
      await captured[0]?.callback();
      const [entry,] = scheduler.getStatus();
      expect(entry?.lastError,).toContain("boom",);
      expect(entry?.runCount,).toBe(0,);
      await expect(scheduler.runOnce("nope",),).rejects.toThrow("Unknown cron job",);
    } finally {
      scheduler.stop();
    }
  });

  test("overlapping runOnce does not double-run an in-flight job", async () => {
    const captured: Captured[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    let runs = 0;
    const scheduler = startScheduler(makeDeps({
      cronImpl: makeFactory(captured,),
      jobs: [
        defineJob({
          name: "a.slow",
          schedule: "@hourly",
          enabled: true,
          run: async () => {
            runs += 1;
            await gate;
            return { runs, };
          },
        },),
      ],
    },),);

    try {
      const first = scheduler.runOnce("a.slow",);
      const second = await scheduler.runOnce("a.slow",);
      expect(second,).toEqual({ skipped: "in_flight", },);

      release();
      await expect(first,).resolves.toEqual({ runs: 1, },);
      expect(runs,).toBe(1,);
      expect(scheduler.getStatus()[0]?.runCount,).toBe(1,);
    } finally {
      scheduler.stop();
    }
  });

  test("rejects unknown overrides and invalid schedules", () => {
    const captured: Captured[] = [];
    expect(() =>
      startScheduler(makeDeps({
        cronImpl: makeFactory(captured,),
        jobs: [defineJob({ name: "a.ok", schedule: "@hourly", enabled: true, run: async () => {}, },),],
        cronConfig: { enabled: true, jobs: { "typo.name": { enabled: true, }, }, },
      },),)
    ).toThrow("Unknown cron job override",);

    expect(() =>
      startScheduler(makeDeps({
        cronImpl: makeFactory(captured,),
        jobs: [defineJob({ name: "a.bad", schedule: "not-a-schedule", enabled: true, run: async () => {}, },),],
      },),)
    ).toThrow("Invalid cron schedule",);
  });

  test("config overrides schedule and enabled; master switch disables all", () => {
    const captured: Captured[] = [];
    const on = startScheduler(makeDeps({
      cronImpl: makeFactory(captured,),
      jobs: [defineJob({ name: "a.job", schedule: "@hourly", enabled: true, run: async () => {}, },),],
      cronConfig: { enabled: true, jobs: { "a.job": { schedule: "@daily", }, }, },
    },),);

    try {
      expect(captured[0]?.expression,).toBe("@daily",);
    } finally {
      on.stop();
    }

    const capturedOff: Captured[] = [];
    const off = startScheduler(makeDeps({
      cronImpl: makeFactory(capturedOff,),
      jobs: [defineJob({ name: "a.job", schedule: "@hourly", enabled: true, run: async () => {}, },),],
      cronConfig: { enabled: false, jobs: {}, },
    },),);

    try {
      expect(capturedOff.length,).toBe(0,);
      expect(off.getStatus()[0]?.enabled,).toBe(false,);
    } finally {
      off.stop();
    }
  });

  test("stop halts handles and unpublishes the scheduler", () => {
    const captured: Captured[] = [];
    const scheduler = startScheduler(makeDeps({
      cronImpl: makeFactory(captured,),
      jobs: [defineJob({ name: "a.job", schedule: "@hourly", enabled: true, run: async () => {}, },),],
    },),);

    expect(getScheduler(),).toBe(scheduler,);
    scheduler.stop();
    expect(captured[0]?.handle.stopped,).toBe(true,);
    expect(getScheduler(),).toBeNull();
  });

  test("unref:false jobs stay refed", () => {
    const captured: Captured[] = [];
    const scheduler = startScheduler(makeDeps({
      cronImpl: makeFactory(captured,),
      jobs: [defineJob({ name: "a.ref", schedule: "@hourly", enabled: true, unref: false, run: async () => {}, },),],
    },),);

    try {
      expect(captured[0]?.handle.unrefed,).toBe(false,);
    } finally {
      scheduler.stop();
    }
  });

  test("status reads reuse the boot-validated next run without reparsing", () => {
    const original = Bun.cron.parse;
    let parses = 0;
    (Bun.cron as unknown as { parse: typeof Bun.cron.parse }).parse = ((
      expression: string,
    ) => {
      parses += 1;
      return original(expression,);
    }) as typeof Bun.cron.parse;

    let scheduler: ReturnType<typeof startScheduler> | undefined;
    try {
      scheduler = startScheduler(makeDeps({
        cronImpl: makeFactory([],),
        jobs: [defineJob({
          name: "a.job",
          schedule: "@hourly",
          enabled: true,
          run: async () => {},
        },),],
      },),);

      expect(parses,).toBe(1,);
      scheduler.getStatus();
      scheduler.getStatus();
      expect(parses,).toBe(1,);
      expect(scheduler.getStatus()[0]?.nextRunAt,).not.toBeNull();
    } finally {
      (Bun.cron as unknown as { parse: typeof Bun.cron.parse }).parse = original;
      scheduler?.stop();
    }
  });

  test("catchUp replays a missed daily tick exactly once and never twice", async () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const ctx = await createTestDb();
    try {
      let runs = 0;
      const job = defineJob({
        name: "test.catchup",
        schedule: "0 3 * * *",
        enabled: true,
        catchUpMs: DAY_MS,
        run: async () => {
          runs += 1;
        },
      },);

      const deps = {
        database: ctx.db,
        config: configSchema.defaults,
        logger: getLogger(),
        jobs: [job,],
        cronImpl: makeFactory([],),
      };

      const first = startScheduler(deps,);
      try {
        await first.catchUp();
        expect(runs,).toBe(1,);
        // Success marker persisted: a second call in the same process is a no-op.
        await first.catchUp();
        expect(runs,).toBe(1,);
      } finally {
        first.stop();
      }

      // Restart over the same DB: the marker dedupes across boots.
      const second = startScheduler({ ...deps, cronImpl: makeFactory([],), },);
      try {
        await second.catchUp();
        expect(runs,).toBe(1,);

        // A tick missed while down (marker older than the window) replays once...
        await ctx.db
          .updateTable("maintenance_state",)
          .set({ last_success_at: new Date(Date.now() - 2 * DAY_MS,).toISOString(), },)
          .execute();

        await second.catchUp();
        expect(runs,).toBe(2,);

        // ...and never twice.
        await second.catchUp();
        expect(runs,).toBe(2,);
      } finally {
        second.stop();
      }
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });

  test("catchUp skips claim-path jobs: both flags replay once, via runCronCatchUp", async () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const ctx = await createTestDb();
    try {
      let runs = 0;
      const job = defineJob({
        name: "test.catchup-both",
        schedule: "0 3 * * *",
        enabled: true,
        catchUp: true,
        catchUpMs: DAY_MS,
        run: async () => {
          runs += 1;
        },
      },);

      const scheduler = startScheduler({
        database: ctx.db,
        config: configSchema.defaults,
        logger: getLogger(),
        jobs: [job,],
        cronImpl: makeFactory([],),
      },);

      try {
        // The registry path must not replay a claim-path-owned job.
        await scheduler.catchUp();
        expect(runs,).toBe(0,);
      } finally {
        scheduler.stop();
      }

      const result = await runCronCatchUp({
        database: ctx.db,
        config: configSchema.defaults,
        logger: getLogger(),
        jobs: [job,],
      },);

      expect(result.ran,).toEqual(["test.catchup-both",],);
      expect(runs,).toBe(1,);

      // The marker helpers the registry path delegates to, exercised directly:
      // a recorded success is fresh; a job with no marker at all is stale.
      const markerJob = {
        def: { name: "test.catchup-both", catchUpMs: DAY_MS, },
        lastRunAt: new Date().toISOString(),
      };

      const jobCtx: JobContext = {
        database: ctx.db,
        config: configSchema.defaults,
        features: featuresForOpts({ config: configSchema.defaults, },),
        logger: getLogger(),
      };

      await recordCatchUpSuccess(markerJob, jobCtx, ctx.db,);
      expect(await isCatchUpStale(markerJob, ctx.db, getLogger(),),).toBe(false,);
      expect(
        await isCatchUpStale(
          { def: { name: "test.never-ran", catchUpMs: DAY_MS, }, lastRunAt: null, },
          ctx.db,
          getLogger(),
        ),
      ).toBe(true,);
    } finally {
      await ctx.db.destroy();
      ctx.sqlite.close();
    }
  });
});
