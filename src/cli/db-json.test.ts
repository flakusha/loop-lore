// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { parseSync, } from "@optique/core";
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { existsSync, mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import path from "node:path";
import { createSqliteDialect, type DB, } from "../db/index";
import { jsonDumpDir, } from "../db/json-dump";
import { runMigrations, } from "../db/migrate";
import { dbJsonParser, runDbJsonCli, } from "./db-json";

const ENV_KEYS = [
  "LOOP_LORE_DB_PATH",
  "LOOP_LORE_BACKUP_DIR",
  "LOOP_LORE_STATE_DIR",
  "LOOP_LORE_INSTANCE",
  "AUTH_REQUIRED",
] as const;

const savedEnv = new Map<string, string | undefined>();
let root = "";
let livePath = "";
let lastStderr = "";

async function cli(args: string[],): Promise<number> {
  const orig = process.stderr.write;
  let stderr = "";
  process.stderr.write = ((chunk: string | Uint8Array,) => {
    stderr += String(chunk,);
    return true;
  }) as typeof process.stderr.write;

  try {
    return await runDbJsonCli(args,);
  } finally {
    process.stderr.write = orig;
    lastStderr = stderr;
  }
}

beforeEach(async () => {
  for (const key of ENV_KEYS) { savedEnv.set(key, process.env[key],); }
  const scratch = path.resolve(import.meta.dir, "..", "..", ".tmp",);
  mkdirSync(scratch, { recursive: true, },);
  root = mkdtempSync(path.join(scratch, "db-json-cli-",),);
  livePath = path.join(root, "state", "live.sqlite",);
  mkdirSync(path.dirname(livePath,), { recursive: true, },);
  process.env.LOOP_LORE_DB_PATH = livePath;
  process.env.LOOP_LORE_BACKUP_DIR = path.join(root, "backups",);
  process.env.LOOP_LORE_STATE_DIR = path.join(root, "state",);
  process.env.LOOP_LORE_INSTANCE = "db-json-cli-test";
  delete process.env.AUTH_REQUIRED;

  const sqlite = new Database(livePath,);
  const db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
  try {
    await runMigrations(db,);
  } finally {
    await db.destroy();
  }

  const writer = new Database(livePath,);
  try {
    writer.run("INSERT INTO users (id, username, display_name) VALUES (?, ?, ?)", [
      "user-1",
      "fixture",
      "Fixture",
    ],);
  } finally {
    writer.close();
  }
},);

afterEach(() => {
  for (const [key, value,] of savedEnv) {
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }

  savedEnv.clear();
  rmSync(root, { recursive: true, force: true, },);
},);

describe("db-json CLI", () => {
  test("accepts dump/restore actions and rejects unknown commands", () => {
    const dump = parseSync(dbJsonParser, ["dump", "--gzip",],);
    expect(dump.success,).toBe(true,);
    if (dump.success) { expect(dump.value,).toEqual({ action: "dump", name: undefined, gzip: true, },); }

    const restore = parseSync(dbJsonParser, ["restore", "snap",],);
    expect(restore.success,).toBe(true,);
    if (restore.success) { expect(restore.value,).toEqual({ action: "restore", name: "snap", },); }

    expect(parseSync(dbJsonParser, ["unknown",],).success,).toBe(false,);
  });

  test("dump and restore via runDbJsonCli replaces the live database", async () => {
    expect(await cli(["dump", "--name", "snap", "--gzip",],), lastStderr,).toBe(0,);
    expect(existsSync(path.join(jsonDumpDir(), "snap", "manifest.json",),),).toBe(true,);

    const writer = new Database(livePath,);
    try {
      writer.run("UPDATE users SET display_name = ? WHERE id = ?", ["Changed", "user-1",],);
    } finally {
      writer.close();
    }

    expect(await cli(["restore", "snap",],), lastStderr,).toBe(0,);
    const reader = new Database(livePath,);
    try {
      expect(
        reader.query<{ display_name: string }, []>("SELECT display_name FROM users WHERE id = 'user-1'",).get()
          ?.display_name,
      ).toBe("Fixture",);
    } finally {
      reader.close();
    }
  });

  test("returns 2 for traversal, duplicate dump names and missing databases", async () => {
    expect(await cli(["dump", "--name", "snap",],), lastStderr,).toBe(0,);
    expect(await cli(["dump", "--name", "snap",],),).toBe(2,);
    expect(await cli(["restore", "../escape",],),).toBe(2,);

    process.env.LOOP_LORE_DB_PATH = path.join(root, "missing.sqlite",);
    expect(await cli(["dump",],),).toBe(2,);
  });
});
