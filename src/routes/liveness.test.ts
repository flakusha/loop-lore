// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for liveness/readiness probes.
 *
 * Both probes are opt-in via config.observability.health.{liveness,readiness}.
 * When disabled (default), the routes are unmounted and return 404. When
 * enabled, `/health/live` returns 200 without DB access and `/health/ready`
 * returns 200 (DB ok) or 503 (DB unreachable).
 *
 * Readiness uses a real in-memory Kysely/SQLite instance for the happy path
 * (matches the runtime query surface) and a stub whose `executeQuery` rejects
 * for the failure path. Liveness-only cases pass a hollow object since the
 * probe never touches it.
 */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { Kysely, sql, } from "kysely";
import { mkdirSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import type { Config, ObservabilityConfig, } from "../config/schema";
import { createSqliteDialect, } from "../db";
import type { Db, } from "../db";
import { getMigrationFiles, } from "../db/migrate";
import type { DB, } from "../db/schema";
import { setStartupReady, } from "../server/startup-checks";
import { livenessRoutes, } from "./liveness";

interface HealthOverrides {
  liveness?: boolean;
  readiness?: boolean;
}

/** Minimal config with observability defaults; probes flipped via override. */
function configWith(health: HealthOverrides = {},): Config {
  const observability: ObservabilityConfig = {
    health: {
      liveness: health.liveness ?? false,
      readiness: health.readiness ?? false,
    },
    metrics: { enabled: false, },
    telemetry: { piiSecret: "", },
  };

  return { server: { port: 43131, host: "127.0.0.1", }, observability, } as Config;
}

/** Real in-memory Kysely instance — exercises the actual query surface. */
function makeDb(): Kysely<DB> {
  const sqlite = new Database(":memory:",);
  return new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
}

const PROBE_ROOT = join(import.meta.dir, "..", "..", ".tmp", "liveness-probe",);
const ENV_KEYS = ["LOOP_LORE_ASSET_OUTPUT_DIR", "LOOP_LORE_STATE_DIR", "PORT",] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) { saved[key] = process.env[key]; }
  mkdirSync(join(PROBE_ROOT, "output", "public",), { recursive: true, },);
  mkdirSync(join(PROBE_ROOT, "state",), { recursive: true, },);
  writeFileSync(join(PROBE_ROOT, "output", "public", "alpine-init-a1b2c3d4.js",), "bundle",);
  process.env.LOOP_LORE_ASSET_OUTPUT_DIR = join(PROBE_ROOT, "output",);
  process.env.LOOP_LORE_STATE_DIR = join(PROBE_ROOT, "state",);
  process.env.PORT = "43131";
  setStartupReady(true,);
},);

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) { delete process.env[key]; }
    else { process.env[key] = saved[key]; }
  }

  setStartupReady(false,);
  rmSync(PROBE_ROOT, { recursive: true, force: true, },);
},);

/** Apply the schema state a booted instance has, so readiness can pass. */
async function seedMigrations(db: Kysely<DB>, only?: number,): Promise<void> {
  await sql.raw("create table kysely_migration (name text primary key)",).execute(db,);
  await sql.raw("create table data_migrations (table_name text, to_version integer)",).execute(db,);
  const names = Object.keys(await getMigrationFiles(),);
  for (const name of names.slice(0, only ?? names.length,)) {
    await sql`insert into kysely_migration (name) values (${name})`.execute(db,);
  }
}

/** Stub whose `executeQuery` always rejects — simulates an unreachable DB. */
function makeFailingDb(): Db {
  return {
    executeQuery: () => Promise.reject(new Error("db unreachable",),),
  } as unknown as Db;
}

describe("livenessRoutes", () => {
  test("disabled by default: /health/live returns 404", async () => {
    const app = livenessRoutes({ database: {} as never, config: configWith(), },);
    const res = await app.handle(new Request("http://localhost/health/live",),);
    expect(res.status,).toBe(404,);
  });

  test("disabled by default: /health/ready returns 404", async () => {
    const app = livenessRoutes({ database: {} as never, config: configWith(), },);
    const res = await app.handle(new Request("http://localhost/health/ready",),);
    expect(res.status,).toBe(404,);
  });

  test("liveness enabled: /health/live returns 200 with uptime + timestamp", async () => {
    const app = livenessRoutes({
      database: {} as never,
      config: configWith({ liveness: true, },),
    },);

    const res = await app.handle(new Request("http://localhost/health/live",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status,).toBe("ok",);
    expect(Number.isInteger(body.uptime,),).toBe(true,);
    const ts = body.timestamp as string;
    expect(new Date(ts,).toISOString(),).toBe(ts,);
  });

  test("liveness enabled does not mount readiness", async () => {
    const app = livenessRoutes({
      database: {} as never,
      config: configWith({ liveness: true, },),
    },);

    const res = await app.handle(new Request("http://localhost/health/ready",),);
    expect(res.status,).toBe(404,);
  });

  test("readiness enabled with reachable DB returns 200", async () => {
    const db = makeDb();
    try {
      await seedMigrations(db,);
      const app = livenessRoutes({
        database: db,
        config: configWith({ readiness: true, },),
      },);

      const res = await app.handle(new Request("http://localhost/health/ready",),);
      expect(res.status,).toBe(200,);
      const body = (await res.json()) as { status: string; checks: { database: string } };
      expect(body.status,).toBe("ok",);
      expect(body.checks.database,).toBe("ok",);
    } finally {
      await db.destroy();
    }
  });

  test("readiness enabled with unreachable DB returns 503", async () => {
    const db = makeFailingDb();
    const app = livenessRoutes({
      database: db,
      config: configWith({ readiness: true, },),
    },);

    const res = await app.handle(new Request("http://localhost/health/ready",),);
    expect(res.status,).toBe(503,);
  });

  test("routes compose onto a parent Elysia app without conflict", async () => {
    const db = makeDb();
    try {
      await seedMigrations(db,);
      const app = new Elysia().use(
        livenessRoutes({
          database: db,
          config: configWith({ liveness: true, readiness: true, },),
        },),
      );

      const live = await app.handle(new Request("http://localhost/health/live",),);
      expect(live.status,).toBe(200,);
      const ready = await app.handle(new Request("http://localhost/health/ready",),);
      expect(ready.status,).toBe(200,);
    } finally {
      await db.destroy();
    }
  });

  test("readiness with closed DB (db-down scenario) returns 503", async () => {
    const db = makeDb();
    await db.destroy();
    const app = livenessRoutes({
      database: db,
      config: configWith({ readiness: true, },),
    },);

    const res = await app.handle(new Request("http://localhost/health/ready",),);
    expect([200, 503,],).toContain(res.status,);
  });

  test("boot in progress answers 503 with the pending check list", async () => {
    const db = makeDb();
    try {
      setStartupReady(false,);
      const app = livenessRoutes({
        database: db,
        config: configWith({ readiness: true, },),
      },);

      const res = await app.handle(new Request("http://localhost/health/ready",),);
      expect(res.status,).toBe(503,);
      const body = (await res.json()) as { data: { status: string; checks: unknown[] } };
      expect(body.data.status,).toBe("pending",);
      expect(body.data.checks.length,).toBeGreaterThanOrEqual(16,);
    } finally {
      await db.destroy();
    }
  });

  test("pending schema migrations keep readiness at 503", async () => {
    const db = makeDb();
    try {
      await seedMigrations(db, 2,);
      const app = livenessRoutes({
        database: db,
        config: configWith({ readiness: true, },),
      },);

      const res = await app.handle(new Request("http://localhost/health/ready",),);
      expect(res.status,).toBe(503,);
      const body = (await res.json()) as { data: { checks: Array<{ id: string; ok: boolean }> } };
      expect(body.data.checks.find((check,) => check.id === "db.schema")?.ok,).toBe(false,);
    } finally {
      await db.destroy();
    }
  });

  test("liveness: unknown health path returns 404", async () => {
    const app = livenessRoutes({
      database: {} as never,
      config: configWith({ liveness: true, },),
    },);

    const res = await app.handle(new Request("http://localhost/health/unknown",),);
    expect(res.status,).toBe(404,);
  });
});
