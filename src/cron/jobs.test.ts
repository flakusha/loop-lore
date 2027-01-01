// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, mock, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { configSchema, } from "../config/schema-class";
import { resolveFeatures, } from "../features/resolve";
import { TravelRouteService, } from "../locations/routes";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertUsers, insertWorldEventLog, insertWorlds, } from "../test-utils/insert-helpers";
import { defaultJobs, } from "./jobs";
import { startScheduler, } from "./registry";
import { stateRotationJobs, } from "./state-rotation-jobs";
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
      "assets.lifecycle",
      "crypto.key-rotation-check",
      "memory.decay",
      "memory.purge",
      "memory.embed-backfill",
      "rag.embed-backfill",
      "rag.asset-sync",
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
      "projects.instance-prune",
      "models.news-poll",
      "models.reaction-grade",
      "models.global-import",
      "models.shadow-grade",
      "rsi.failure-cluster-mining",
      "rag-extract.cleanup",
      "state.footprint-warn",
      "db.wal-checkpoint",
      "state.jsonl-rotation",
    ],);

    for (const job of jobs) {
      expect(Bun.cron.parse(job.schedule,),).not.toBeNull();
    }
  });

  test("state rotation jobs are registered in the default catalog", () => {
    const names = defaultJobs().map((job,) => job.name);
    for (const job of stateRotationJobs()) {
      expect(names,).toContain(job.name,);
    }
  });

  test("grading kill-switch skips the five model grading jobs when disabled,", async () => {
    const { db, sqlite, } = await createTestDb();
    const gradingNames = [
      "models.rankings-prune",
      "models.news-poll",
      "models.reaction-grade",
      "models.global-import",
      "models.shadow-grade",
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
        const statuses = on.scheduler.getStatus();
        expect(
          statuses.filter((s,) => gradingNames.includes(s.name,) && s.name !== "models.shadow-grade")
            .every((s,) => s.enabled),
        ).toBe(true,);

        expect(statuses.filter((s,) => s.name === "models.shadow-grade").every((s,) => !s.enabled),).toBe(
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
          statuses.filter((s,) => !gradingNames.includes(s.name,)).every((s,) => s.enabled),
        ).toBe(true,);

        expect(off.getScheduled(),).toBe(defaultJobs().length - 5,);
      } finally {
        off.scheduler.stop();
      }
    } finally {
      sqlite.close();
    }
  });

  test("shadow grading needs both gates and returns count-only stats", async () => {
    const { db, sqlite, } = await createTestDb();
    const shadowJob = defaultJobs().find((job,) => job.name === "models.shadow-grade");
    expect(shadowJob,).toBeDefined();
    expect(shadowJob?.schedule,).toBe("0 * * * *",);
    expect(shadowJob?.enabled,).toBe(false,);
    if (!shadowJob) { return; }

    const realShadow = await import("../models/grading-shadow");
    // Value-snapshot before mock.module: Bun rewrites the namespace live bindings.
    const realSnapshot: Record<string, unknown> = { ...realShadow, };
    const stats = { observations: 3, skipped: 1, groups: 2, characteristics: 2, };
    const calls: Array<{ database: unknown; options: unknown }> = [];
    const runShadow = mock(async (database: unknown, options: unknown,) => {
      calls.push({ database, options, },);
      return { runId: "run-1", created: true, stats, };
    },);

    mock.module("../models/grading-shadow", () => ({
      ...realSnapshot,
      runShadowGradingFromAttempts: runShadow,
    }),);

    const configFor = (gradingEnabled: boolean, jobEnabled: boolean,) => ({
      ...configSchema.defaults,
      cron: {
        ...configSchema.defaults.cron,
        grading: { enabled: gradingEnabled, },
        jobs: { "models.shadow-grade": { enabled: jobEnabled, }, },
      },
    });

    let scheduled = 0;
    const cronImpl = () => {
      scheduled++;
      return stubFactory();
    };

    try {
      const blocked = startScheduler({
        database: db,
        config: configFor(false, true,),
        logger: createLogger({ level: "fatal", },),
        jobs: [shadowJob,],
        cronImpl,
      },);

      try {
        expect(blocked.getStatus()[0]?.enabled,).toBe(false,);
        expect(scheduled,).toBe(0,);
      } finally {
        blocked.stop();
      }

      const enabled = startScheduler({
        database: db,
        config: configFor(true, true,),
        logger: createLogger({ level: "fatal", },),
        jobs: [shadowJob,],
        cronImpl,
      },);

      try {
        expect(enabled.getStatus()[0]?.enabled,).toBe(true,);
        expect(scheduled,).toBe(1,);
        const result = await enabled.runOnce("models.shadow-grade",);
        expect(result,).toEqual({ created: true, stats, },);
        expect(calls.length,).toBe(1,);
        expect(calls[0]?.database,).toBe(db,);
        expect(calls[0]?.options,).toEqual({ rubricVersion: "cron-shadow-v1", },);
      } finally {
        enabled.stop();
      }
    } finally {
      mock.module("../models/grading-shadow", () => realSnapshot,);
      sqlite.close();
    }
  });

  test("rsi failure-cluster mining runs weekly", () => {
    const job = defaultJobs().find((j,) => j.name === "rsi.failure-cluster-mining");
    expect(job,).toBeDefined();
    expect(job?.schedule,).toBe("0 4 * * 0",);
    expect(job?.enabled,).toBe(true,);
  });

  test("projects.instance-prune registers daily and prunes ungated with federation off", async () => {
    const { db, sqlite, } = await createTestDb();
    const { enrolInstanceProject, } = await import("../projects/project-service");

    try {
      await db
        .insertInto("projects",)
        .values({
          id: "prune-job-project",
          root: "/tmp/prune-job-project",
          common_dir: "/tmp/prune-job-project",
          display_name: "Prune Job Project",
        },)
        .execute();

      await enrolInstanceProject(db, { instanceId: "prune-job-stale", projectId: "prune-job-project", },);
      await enrolInstanceProject(db, { instanceId: "prune-job-fresh", projectId: "prune-job-project", },);
      const nowMs = Date.now();
      await db
        .updateTable("instance_projects",)
        .set({ last_heartbeat_at: new Date(nowMs - 604_800_001,).toISOString(), },)
        .where("instance_id", "=", "prune-job-stale",)
        .execute();

      const job = defaultJobs().find((j,) => j.name === "projects.instance-prune");
      expect(job,).toBeDefined();
      expect(job?.schedule,).toBe("0 3 * * *",);
      expect(job?.enabled,).toBe(true,);

      const config = {
        ...configSchema.defaults,
        federation: {
          ...configSchema.defaults.federation,
          enabled: false,
        },
      };

      const scheduler = startScheduler({
        database: db,
        config,
        features: resolveFeatures("local-only",),
        logger: createLogger({ level: "fatal", },),
        jobs: defaultJobs(),
        cronImpl: () => stubFactory(),
      },);

      try {
        expect(await scheduler.runOnce("projects.instance-prune",),).toEqual({ deleted: 1, },);
        const remaining = await db
          .selectFrom("instance_projects",)
          .select("instance_id",)
          .orderBy("instance_id", "asc",)
          .execute();

        expect(remaining.map((r,) => r.instance_id),).toEqual(["prune-job-fresh",],);
      } finally {
        scheduler.stop();
      }
    } finally {
      sqlite.close();
    }
  });

  test("locations.tick replays mint no duplicates and follow MAX+1", async () => {
    const { db, sqlite, } = await createTestDb();
    const owner = "cron-travel-owner";
    await insertUsers(db, owner, "Cron Travel Owner", { id: owner, },);
    const worldId = randomUUID();
    await insertWorlds(db, owner, "Cron Travel World", { id: worldId, },);
    sqlite.run(
      `INSERT INTO world_simulation_state (world_id, next_tick_at, tick_count)
       VALUES (?, '1970-01-01T00:00:00.000Z', 7)`,
      [worldId,],
    );

    const routes = new TravelRouteService(db,);
    const routeId = await routes.createRoute({
      worldId,
      name: "Cron Loop",
      kind: "sea",
      loop: true,
      secondsPerUnit: 60,
    },);

    const makeStop = (name: string,): string => {
      const id = randomUUID();
      sqlite.run(
        `INSERT INTO locations (id, world_id, name, description, connections, publication_status, parent_location_id, kind, mobility_mode)
         VALUES (?, ?, ?, '', '[]', 'draft', NULL, 'transit', 'static')`,
        [id, worldId, name,],
      );

      return id;
    };

    await routes.addStop({ routeId, locationId: makeStop("a",), stopOrder: 0, },);
    await routes.addStop({ routeId, locationId: makeStop("b",), stopOrder: 1, },);
    const ship = randomUUID();
    sqlite.run(
      `INSERT INTO locations (id, world_id, name, description, connections, publication_status, parent_location_id, kind, mobility_mode)
       VALUES (?, ?, 'ship', '', '[]', 'draft', NULL, 'transport', 'free')`,
      [ship, worldId,],
    );

    await routes.attachTransport(ship, routeId,);

    const scheduler = startScheduler({
      database: db,
      config: configSchema.defaults,
      logger: createLogger({ level: "fatal", },),
      jobs: defaultJobs(),
      cronImpl: () => stubFactory(),
    },);

    try {
      await scheduler.runOnce("locations.tick",);
      const first = sqlite.query(
        `SELECT tick_index, dedupe_key FROM world_event_log WHERE subject_id = ?`,
      ).all(ship,) as { tick_index: number; dedupe_key: string }[];

      expect(first.length,).toBeGreaterThan(1,);
      // Dev semantics (bugfix-1205 15b86d63c): the transport tick_index comes from
      // MAX(tick_index)+1 over the event log — 1 on an empty log — not from the
      // persisted world tick cursor (seeded to 7 above).
      expect(first.every((row,) => row.tick_index === 1),).toBe(true,);

      await scheduler.runOnce("locations.tick",);
      const replayed = sqlite.query(
        `SELECT tick_index, dedupe_key FROM world_event_log WHERE subject_id = ?`,
      ).all(ship,) as { tick_index: number; dedupe_key: string }[];

      const keys = replayed.map((row,) => row.dedupe_key);
      // A replay never reuses a dedupe key, so no arrival is silently dropped.
      expect(new Set(keys,).size,).toBe(keys.length,);
      const ticks = [...new Set(replayed.map((row,) => row.tick_index),),].sort((a, b,) => a - b);
      // The second run minted exactly one newer tick: previous max + 1.
      expect(ticks,).toEqual([1, 2,],);
    } finally {
      scheduler.stop();
      sqlite.close();
    }
  });

  test("autonomy.world-tick prunes stale events by the persisted tick cursor", async () => {
    const { db, sqlite, } = await createTestDb();
    const owner = "cron-event-prune-owner";
    await insertUsers(db, owner, "Cron Event Owner", { id: owner, },);
    const worldId = randomUUID();
    await insertWorlds(db, owner, "Cron Event World", { id: worldId, },);
    const currentTick = 200_000;
    sqlite.run(
      `INSERT INTO world_simulation_state (world_id, next_tick_at, tick_count)
       VALUES (?, '2999-01-01T00:00:00.000Z', ?)`,
      [worldId, currentTick,],
    );

    const stale = await insertWorldEventLog(
      db,
      worldId,
      "location:discovered",
      currentTick - 129_601,
      "prune-stale",
    );

    const current = await insertWorldEventLog(
      db,
      worldId,
      "location:discovered",
      currentTick,
      "prune-current",
    );

    const scheduler = startScheduler({
      database: db,
      config: configSchema.defaults,
      logger: createLogger({ level: "fatal", },),
      jobs: defaultJobs(),
      cronImpl: () => stubFactory(),
    },);

    try {
      await scheduler.runOnce("autonomy.world-tick",);
      const rows = sqlite.query(`SELECT id FROM world_event_log`,).all() as { id: string }[];
      expect(rows.map((row,) => row.id),).toEqual([current,],);
      expect(rows.map((row,) => row.id),).not.toContain(stale,);
    } finally {
      scheduler.stop();
      sqlite.close();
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
    const { db, sqlite, } = await createTestDb();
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
      sqlite.close();
    }
  });

  test("local-only profile with federation enabled skips all four jobs", async () => {
    const { db, sqlite, } = await createTestDb();
    const config = {
      ...configSchema.defaults,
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
      features: resolveFeatures("local-only",),
      logger: createLogger({ level: "fatal", },),
      jobs: defaultJobs(),
      cronImpl: () => stubFactory(),
    },);

    try {
      for (
        const name of [
          "federation.gossip",
          "federation.resync",
          "federation.outbox-drain",
          "federation.storage-reconcile",
        ]
      ) {
        expect(await scheduler.runOnce(name,),).toEqual({ skipped: "federation.disabled", },);
      }
    } finally {
      scheduler.stop();
      sqlite.close();
    }
  });

  test("outbox-drain and storage-reconcile run enabled against a migrated db", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "loop-lore-fed-jobs-",),);
    const config = {
      ...configSchema.defaults,
      server: { ...configSchema.defaults.server, host: "localhost", port: 1, },
      assets: { ...configSchema.defaults.assets, uploadDir, },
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
      const drained = await scheduler.runOnce("federation.outbox-drain",) as {
        checked: number;
        delivered: number;
        retried: number;
        dead: number;
      };

      expect(drained.checked,).toBe(0,);
      expect(drained.delivered,).toBe(0,);
      const reconcile = await scheduler.runOnce("federation.storage-reconcile",) as {
        status: string;
        vanished: number;
        orphans: number;
      };

      expect(reconcile.status,).toBe("in-sync",);
      expect(reconcile.vanished,).toBe(0,);
      expect(reconcile.orphans,).toBe(0,);
    } finally {
      scheduler.stop();
      rmSync(uploadDir, { recursive: true, force: true, },);
      sqlite.close();
    }
  });

  test("relay-only profile keeps federation gossip running", async () => {
    const { db, sqlite, } = await createTestDb();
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
      features: resolveFeatures("relay-only",),
      logger: createLogger({ level: "fatal", },),
      jobs: defaultJobs(),
      cronImpl: () => stubFactory(),
    },);

    try {
      const gossip = await scheduler.runOnce("federation.gossip",) as { tick: number };
      expect(gossip.tick,).toBeGreaterThan(0,);
    } finally {
      scheduler.stop();
      sqlite.close();
    }
  });

  test("gossip poll summary surfaces unknown-project ingest drops", async () => {
    const { db, sqlite, } = await createTestDb();
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        Response.json({
          instanceId: "peer-inst:9",
          peers: [],
          instanceProjects: [{ instanceId: "peer-inst:9", projectId: "prj-missing", caps: ["chat",], },],
          instanceProjectsTotal: 1,
        },),
    },);

    const config = {
      ...configSchema.defaults,
      server: { ...configSchema.defaults.server, host: "localhost", port: 1, },
      federation: {
        enabled: true,
        seeds: [`http://127.0.0.1:${server.port}`,],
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
      const gossip = await scheduler.runOnce("federation.gossip",) as {
        tick: number;
        ingestDroppedUnknownProject?: number;
      };

      expect(gossip.tick,).toBeGreaterThan(0,);
      expect(gossip.ingestDroppedUnknownProject,).toBe(1,);
    } finally {
      scheduler.stop();
      server.stop();
      const { resetGossipService, } = await import("../federation/gossip");
      resetGossipService();
      sqlite.close();
    }
  });
});
