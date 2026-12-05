// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { configSchema, } from "../config/schema-class";
import { TravelRouteService, } from "../locations/routes";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertUsers, insertWorldEventLog, insertWorlds, } from "../test-utils/insert-helpers";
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
    ],);

    for (const job of jobs) {
      expect(Bun.cron.parse(job.schedule,),).not.toBeNull();
    }
  });

  test("grading kill-switch skips the four model grading jobs when disabled,", async () => {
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

        expect(on.getScheduled(),).toBe(defaultJobs().length,);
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

        expect(off.getScheduled(),).toBe(defaultJobs().length - 4,);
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
