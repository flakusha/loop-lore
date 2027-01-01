// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: JSON DB dump/restore CLI against an isolated temp instance.
 *
 * Spawns the real `src/cli/db-json.ts dump/restore` commands with a unique
 * per-test state/backup root and migrated file DB, then verifies the restored
 * file preserves counters, FTS, BLOBs, JSON text, 64-bit integers and FKs.
 */

import { createSqliteDialect, type DB, } from "@/db/index";
import { runMigrations, } from "@/db/migrate";
import { createLogger, } from "@/logger";
import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { existsSync, mkdtempSync, readdirSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, resolve, } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..",);
const INSTANCE_SLUG = "json-db-dump-e2e";
const DUMP_NAME = "e2e-snapshot";
const ROOT_KEY = new Uint8Array([0, 1, 2, 253, 254, 255,],);
const META_JSON = '{"a":1,"b":"c"}';
const BIG_INT = 9_007_199_254_740_993n;

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function childEnv(envRoot: string, livePath: string,): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value,] of Object.entries(process.env,)) {
    if (value !== undefined) { env[key] = value; }
  }

  delete env["LOOP_LORE_DB_PATH"];
  delete env["LOOP_LORE_STATE_DIR"];
  delete env["LOOP_LORE_BACKUP_DIR"];
  delete env["LOOP_LORE_INSTANCE"];
  delete env["AUTH_REQUIRED"];
  return {
    ...env,
    NODE_ENV: "test",
    LOOP_LORE_RUN_MODE: "dev",
    LOOP_LORE_INSTANCE: INSTANCE_SLUG,
    LOOP_LORE_STATE_DIR: join(envRoot, "state",),
    LOOP_LORE_BACKUP_DIR: join(envRoot, "backups",),
    LOOP_LORE_DB_PATH: livePath,
  };
}

function spawnCli(args: string[], envRoot: string, livePath: string,): CliResult {
  const result = Bun.spawnSync(["bun", "run", "src/cli/db-json.ts", ...args,], {
    cwd: REPO_ROOT,
    env: childEnv(envRoot, livePath,),
    stdout: "pipe",
    stderr: "pipe",
  },);

  return {
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

async function seedDatabase(livePath: string,): Promise<void> {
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

    writer.run("INSERT INTO actors (id, display_name) VALUES (?, ?)", ["actor-1", "Fixture Actor",],);
    writer.run("INSERT INTO chats (id, name, created_by) VALUES (?, ?, ?)", [
      "chat-1",
      "Fixture Chat",
      "user-1",
    ],);

    writer.run("INSERT INTO chat_participants (chat_id, actor_id) VALUES (?, ?)", ["chat-1", "actor-1",],);
    writer.run(
      "INSERT INTO messages (id, chat_id, actor_id, role, content, content_plaintext, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ["msg-1", "chat-1", "actor-1", "user", "fixture message", "zanzibarfixturetoken", "visible",],
    );

    writer.run(
      "INSERT INTO e2e_sessions (id, sender_actor_id, root_key) VALUES (?, ?, ?)",
      ["e2e-1", "actor-1", ROOT_KEY,],
    );

    writer.run(
      "INSERT INTO rag_documents (id, source_kind, source_id, content_hash, status, meta_json, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["rag-1", "fixture", "src-1", "hash-1", "ready", META_JSON, BIG_INT, 2n,],
    );
  } finally {
    writer.close();
  }
}

describe("JSON DB dump/restore CLI E2E", () => {
  let root: string;
  let livePath: string;
  let dumpDir: string;
  let backupDir: string;

  beforeAll(async () => {
    try {
      createLogger({ level: "error", },);
    } catch {
      /* already initialized */
    }

    root = mkdtempSync(join(tmpdir(), "loop-lore-json-db-e2e-",),);
    livePath = join(root, "live.db",);
    backupDir = join(root, "backups", INSTANCE_SLUG, "db",);
    dumpDir = join(backupDir, "json", DUMP_NAME,);
    await seedDatabase(livePath,);
  },);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true, },);
  },);

  test("dump then restore via CLI recovers the snapshot and keeps a pre-restore backup", async () => {
    const dumpResult = spawnCli(["dump", "--name", DUMP_NAME, "--gzip",], root, livePath,);
    if (dumpResult.exitCode !== 0) {
      throw new Error(`db:dump failed (${dumpResult.exitCode}): ${dumpResult.stderr}${dumpResult.stdout}`,);
    }

    expect(dumpResult.stdout,).toContain("Dumped",);
    expect(existsSync(join(dumpDir, "manifest.json",),),).toBe(true,);

    // Mutate the live DB after the dump; restore must replace, not merge.
    const mutator = new Database(livePath,);
    try {
      mutator.run(
        "INSERT INTO messages (id, chat_id, actor_id, role, content, content_plaintext, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ["msg-after-dump", "chat-1", "actor-1", "user", "after dump", "afterdumpfixturetoken", "visible",],
      );
    } finally {
      mutator.close();
    }

    const restoreResult = spawnCli(["restore", DUMP_NAME,], root, livePath,);
    if (restoreResult.exitCode !== 0) {
      throw new Error(`db:restore failed (${restoreResult.exitCode}): ${restoreResult.stderr}${restoreResult.stdout}`,);
    }

    expect(restoreResult.stdout,).toContain("Restored",);
    expect(restoreResult.stdout,).toContain("Restart required",);
    expect(
      readdirSync(backupDir,).some((name,) => name.startsWith("loop-lore-",) && name.endsWith(".db",)),
    ).toBe(true,);

    const restored = new Database(livePath, { readonly: true, },);
    try {
      expect(restored.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM messages",).get()?.count,).toBe(1,);
      expect(
        restored.query<{ visible_message_count: number }, []>(
          "SELECT visible_message_count FROM chats WHERE id = 'chat-1'",
        ).get()?.visible_message_count,
      ).toBe(1,);

      expect(
        restored.query<{ message_id: string }, []>(
          "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'zanzibarfixturetoken'",
        ).get()?.message_id,
      ).toBe("msg-1",);

      expect(
        restored.query<{ message_id: string }, []>(
          "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'afterdumpfixturetoken'",
        ).get(),
      ).toBeNull();

      const sessionRow = restored.query<{ root_key: Uint8Array }, []>(
        "SELECT root_key FROM e2e_sessions WHERE id = 'e2e-1'",
      ).get();

      expect(Array.from(sessionRow?.root_key ?? [],),).toEqual(Array.from(ROOT_KEY,),);

      expect(
        restored.query<{ meta_json: string }, []>(
          "SELECT meta_json FROM rag_documents WHERE id = 'rag-1'",
        ).get()?.meta_json,
      ).toBe(META_JSON,);

      const bigIntStatement = restored.query<{ created_at: bigint }, []>(
        "SELECT created_at FROM rag_documents WHERE id = 'rag-1'",
      );

      bigIntStatement.safeIntegers(true,);
      expect(bigIntStatement.get()?.created_at,).toBe(BIG_INT,);

      expect(restored.query("PRAGMA foreign_key_check",).all(),).toEqual([],);
      expect(
        restored.query<{ integrity_check: string }, []>("PRAGMA integrity_check",).get()?.integrity_check,
      ).toBe("ok",);
    } finally {
      restored.close();
    }

    const rejected = spawnCli(["restore", "../escape",], root, livePath,);
    expect(rejected.exitCode,).toBe(2,);
    expect(rejected.stderr,).toMatch(/Invalid dump name/i,);
  });
});
