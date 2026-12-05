// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { configSchema, } from "../config/schema-class";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { defaultJobs, } from "./jobs";
import { startScheduler, } from "./registry";
import type { CronHandle, } from "./types";

createLogger({ level: "fatal", },);

/** Inert handle: jobs never fire on a timer in tests; `runOnce` drives runs. */
function stubFactory(): CronHandle {
  const handle: CronHandle = {
    stop: () => handle,
    ref: () => handle,
    unref: () => handle,
  };

  return handle;
}

describe("cron default jobs", () => {
  test("catalog names and schedules are valid", () => {
    const jobs = defaultJobs();
    expect(jobs.map((j,) => j.name),).toEqual([
      "integrity.check",
      "telemetry.retention",
      "chat.unread-reconcile",
      "logs.retention",
      "chat.archive-expiration",
      "async.offload",
      "crypto.key-rotation-check",
      "memory.decay",
      "memory.purge",
      "federation.gossip",
      "federation.resync",
      "federation.outbox-drain",
      "federation.storage-reconcile",
      "providers.health-rescan",
      "autonomy.world-tick",
      "locations.tick",
      "chat.scheduled",
      "nsfw.status-sweep",
      "models.rankings-prune",
      "models.news-poll",
      "models.reaction-grade",
      "models.global-import",
      "rsi.failure-cluster-mining",
      "models.shadow-grade",
    ],);

    for (const job of jobs) {
      expect(Bun.cron.parse(job.schedule,),).not.toBeNull();
    }
  });

  test("grading kill-switch skips the four model grading jobs when disabled (shadow-grade stays opt-in),", async () => {
    const { db, sqlite, } = await createTestDb();
    const gradingNames = [
      "models.rankings-prune",
      "models.news-poll",
      "models.reaction-grade",
      "models.global-import",
    ];

    const start = (gradingEnabled: boolean | undefined,) => {
      const config = gradingEnabled === undefined
        ? configSchema.defaults
        : {
          ...configSchema.defaults,
          cron: { ...configSchema.defaults.cron, grading: { enabled: gradingEnabled, }, },
        };

      let scheduled = 0;
      const scheduler = startScheduler({
        database: db,
        config,
        logger: createLogger({ level: "fatal", },),
        jobs: defaultJobs(),
        cronImpl: () => {
          scheduled++;
          return stubFactory();
        },
      },);

      return { scheduler, getScheduled: () => scheduled, };
    };

    try {
      // Default and explicit-on both keep today's behavior.
      const on = start(undefined,);
      try {
        expect(on.scheduler.getStatus().filter((s,) => gradingNames.includes(s.name,)).every((s,) => s.enabled),).toBe(
          true,
        );

        expect(on.getScheduled(),).toBe(defaultJobs().length - 1,);
      } finally {
        on.scheduler.stop();
      }

      const off = start(false,);
      try {
        const statuses = off.scheduler.getStatus();
        expect(statuses.filter((s,) => gradingNames.includes(s.name,)).every((s,) => !s.enabled),).toBe(true,);
        expect(
          statuses.filter((s,) => !gradingNames.includes(s.name,) && s.name !== "models.shadow-grade").every((s,) =>
            s.enabled
          ),
        ).toBe(true,);

        expect(off.getScheduled(),).toBe(defaultJobs().length - 5,);
      } finally {
        off.scheduler.stop();
      }
    } finally {
      sqlite.close();
    }
  });

  test("rsi failure-cluster mining runs weekly", () => {
    const job = defaultJobs().find((j,) => j.name === "rsi.failure-cluster-mining");
    expect(job,).toBeDefined();
    expect(job?.schedule,).toBe("0 4 * * 0",);
    expect(job?.enabled,).toBe(true,);
  });

  test("shadow grading is opt-in and skipped by default", async () => {
    const job = defaultJobs().find((j,) => j.name === "models.shadow-grade");
    expect(job,).toBeDefined();
    expect(job?.enabled,).toBe(false,);

    const { db, } = await createTestDb();
    const scheduler = startScheduler({
      database: db,
      config: configSchema.defaults,
      logger: createLogger({ level: "fatal", },),
      jobs: defaultJobs(),
      cronImpl: () => stubFactory(),
    },);

    try {
      expect(await scheduler.runOnce("models.shadow-grade",),).toEqual({ skipped: "disabled", },);
      const status = scheduler.getStatus().find((s,) => s.name === "models.shadow-grade");
      expect(status?.enabled,).toBe(false,);
      expect(status?.runCount,).toBe(1,);
    } finally {
      scheduler.stop();
    }
  });

  // Two network-backed jobs (news-poll, global-import) hit live feeds;
  // stub fetch with 500s everywhere so the catalog test asserts job
  // wiring success, not feed reachability (covered per-feed in
  // news.test.ts / boards-importers.test.ts with body fixtures).
  test("every job runOnce succeeds against a migrated db", async () => {
    const failingFetch = async (_url: string | URL | Request,) => new Response("offline", { status: 500, },);
    const priorFetch = globalThis.fetch;
    globalThis.fetch = failingFetch as typeof fetch;
    const { db, } = await createTestDb();
    const scheduler = startScheduler({
      database: db,
      config: configSchema.defaults,
      logger: createLogger({ level: "fatal", },),
      jobs: defaultJobs(),
      cronImpl: () => stubFactory(),
    },);

    try {
      for (const job of defaultJobs()) {
        await scheduler.runOnce(job.name,);
      }

      const statuses = scheduler.getStatus();
      expect(statuses.every((s,) => s.runCount === 1 && s.lastError === null),).toBe(true,);
    } finally {
      globalThis.fetch = priorFetch;
      scheduler.stop();
    }
  });
});

describe("federation jobs", () => {
  test("gossip and resync run enabled against an empty registry", async () => {
    const { db, } = await createTestDb();
    const config = {
      ...configSchema.defaults,
      server: { ...configSchema.defaults.server, host: "localhost", port: 1, },
      federation: {
        enabled: true,
        seeds: [],
        peers: [],
        meshPsk: "",
        duplication: { mode: "trusted" as const, peers: [], },
      },
    };

    const scheduler = startScheduler({
      database: db,
      config,
      logger: createLogger({ level: "fatal", },),
      jobs: defaultJobs(),
      cronImpl: () => stubFactory(),
    },);

    try {
      const gossip = await scheduler.runOnce("federation.gossip",) as { tick: number };
      expect(gossip.tick,).toBe(1,);
      const resync = await scheduler.runOnce("federation.resync",);
      expect(resync,).toEqual({ checked: 0, alive: 0, expired: 0, },);
    } finally {
      scheduler.stop();
    }
  });
});
