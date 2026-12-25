// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, sql, } from "kysely";
import { mkdirSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { createConfigSchema, } from "../config/schema-class";
import { createSqliteDialect, } from "../db";
import { getMigrationFiles, } from "../db/migrate";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { collectStartupChecks, isStartupReady, setStartupReady, STARTUP_CHECK_IDS, } from "./startup-checks";

const ROOT = join(import.meta.dir, "..", "..", ".tmp", `startup-checks-${Math.random().toString(36,).slice(2, 10,)}`,);
const STATE = join(ROOT, "state",);
const OUTPUT = join(ROOT, "output",);
const ENV_KEYS = ["LOOP_LORE_ASSET_OUTPUT_DIR", "LOOP_LORE_STATE_DIR", "LOOP_LORE_INSTANCE", "PORT",] as const;
const saved: Record<string, string | undefined> = {};

async function makeDb(appliedOverride?: string[],): Promise<Kysely<DB>> {
  const sqlite = new Database(":memory:",);
  const db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
  await sql.raw("create table kysely_migration (name text primary key)",).execute(db,);
  await sql.raw(
    "create table data_migrations (table_name text, from_version integer, to_version integer, description text)",
  ).execute(db,);

  await sql.raw("create table system_config (key text primary key)",).execute(db,);
  const applied = appliedOverride ?? Object.keys(await getMigrationFiles(),);
  for (const name of applied) {
    await sql`insert into kysely_migration (name) values (${name})`.execute(db,);
  }

  await sql`insert into system_config (key) values ('probe')`.execute(db,);
  return db;
}

beforeEach(() => {
  createLogger({ level: "error", },);
  for (const key of ENV_KEYS) { saved[key] = process.env[key]; }
  mkdirSync(join(OUTPUT, "public",), { recursive: true, },);
  mkdirSync(STATE, { recursive: true, },);
  writeFileSync(join(OUTPUT, "public", "alpine-init-a1b2c3d4.js",), "bundle",);
  process.env.LOOP_LORE_ASSET_OUTPUT_DIR = OUTPUT;
  process.env.LOOP_LORE_STATE_DIR = STATE;
  process.env.LOOP_LORE_INSTANCE = "startup-probe";
  process.env.PORT = "43129";
  setStartupReady(true,);
},);

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) { delete process.env[key]; }
    else { process.env[key] = saved[key]; }
  }

  setStartupReady(false,);
  rmSync(ROOT, { recursive: true, force: true, },);
},);

describe("collectStartupChecks", () => {
  test("reports every startup activity with resolved paths", async () => {
    const db = await makeDb();
    try {
      const report = await collectStartupChecks({ config: createConfigSchema().defaults, database: db, },);
      expect(report.checks.map((check,) => check.id),).toContain("state.dirs",);
      expect(report.checks.map((check,) => check.id),).toContain("watchdog",);
      expect(report.checks.length,).toBeGreaterThanOrEqual(16,);
      expect(report.paths.publicDir,).toBe(join(OUTPUT, "public",),);
      expect(report.checks.find((check,) => check.id === "db.schema")?.ok,).toBe(true,);
      expect(report.requiredOk,).toBe(true,);
      expect(report.checks.find((check,) => check.id === "provider.health")?.required,).toBe(false,);
    } finally {
      await db.destroy();
    }
  });

  test("an orphaned schema migration fails the required schema check", async () => {
    const db = await makeDb([...Object.keys(await getMigrationFiles(),), "999_orphan",],);
    try {
      const report = await collectStartupChecks({ config: createConfigSchema().defaults, database: db, },);
      const schema = report.checks.find((check,) => check.id === "db.schema");
      expect(schema?.ok,).toBe(false,);
      expect(schema?.hint,).toContain("orphaned",);
      expect(report.requiredOk,).toBe(false,);
    } finally {
      await db.destroy();
    }
  });

  test("a missing bundle during boot is reported as pending, not a failure", async () => {
    const db = await makeDb();
    rmSync(join(OUTPUT, "public", "alpine-init-a1b2c3d4.js",),);
    setStartupReady(false,);
    try {
      const report = await collectStartupChecks({ config: createConfigSchema().defaults, database: db, },);
      expect(report.pending,).toContain("frontend.build",);
      expect(report.ready,).toBe(false,);
    } finally {
      await db.destroy();
    }
  });

  test("reports the TUI log path as a missing optional check", async () => {
    const db = await makeDb();
    try {
      const report = await collectStartupChecks({ config: createConfigSchema().defaults, database: db, },);
      expect(report.paths.tuiLog,).toBe(join(STATE, "startup-probe", "logs", "tui.jsonl",),);
      const tuiLog = report.checks.find((check,) => check.id === "tui.log");
      expect(tuiLog?.ok,).toBe(false,);
      expect(tuiLog?.required,).toBe(false,);
      expect(tuiLog?.hint,).toContain("missing",);
      expect(report.requiredOk,).toBe(true,);
    } finally {
      await db.destroy();
    }
  });

  test("reports an existing TUI log as present", async () => {
    const logDir = join(STATE, "startup-probe", "logs",);
    mkdirSync(logDir, { recursive: true, },);
    writeFileSync(join(logDir, "tui.jsonl",), "",);
    const db = await makeDb();
    try {
      const report = await collectStartupChecks({ config: createConfigSchema().defaults, database: db, },);
      const tuiLog = report.checks.find((check,) => check.id === "tui.log");
      expect(tuiLog?.ok,).toBe(true,);
      expect(tuiLog?.hint,).toBe(join(logDir, "tui.jsonl",),);
    } finally {
      await db.destroy();
    }
  });

  test("counts the chats still at the plaintext none tier without failing readiness", async () => {
    const db = await makeDb();
    try {
      await sql`create table chats (encryption_level text)`.execute(db,);
      await sql`insert into chats (encryption_level) values ('none'), ('none'), ('standard')`.execute(db,);
      const report = await collectStartupChecks({ config: createConfigSchema().defaults, database: db, },);
      const noneTier = report.checks.find((check,) => check.id === "encryption.none-tier");
      expect(noneTier?.ok,).toBe(true,);
      expect(noneTier?.required,).toBe(false,);
      expect(noneTier?.hint,).toBe("2 chats still at encryption_level none (plaintext)",);
      expect(report.requiredOk,).toBe(true,);
    } finally {
      await db.destroy();
    }
  });

  test("reports nothing to re-encrypt when no chat is at the none tier", async () => {
    const db = await makeDb();
    try {
      await sql`create table chats (encryption_level text)`.execute(db,);
      await sql`insert into chats (encryption_level) values ('standard')`.execute(db,);
      const report = await collectStartupChecks({ config: createConfigSchema().defaults, database: db, },);
      const noneTier = report.checks.find((check,) => check.id === "encryption.none-tier");
      expect(noneTier?.ok,).toBe(true,);
      expect(noneTier?.hint,).toBeUndefined();
    } finally {
      await db.destroy();
    }
  });
});

describe("startup check identity", () => {
  test("the published check ids are stable", () => {
    expect(STARTUP_CHECK_IDS,).toContain("config.load",);
    expect(STARTUP_CHECK_IDS,).toContain("db.schema",);
    expect(STARTUP_CHECK_IDS.length,).toBeGreaterThan(10,);
  });

  test("isStartupReady reflects the boot transition", () => {
    setStartupReady(true,);
    expect(isStartupReady(),).toBe(true,);
    setStartupReady(false,);
    expect(isStartupReady(),).toBe(false,);
    setStartupReady(true,);
  });
});
