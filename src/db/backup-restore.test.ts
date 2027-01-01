// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLogger, } from "../logger";
import {
  createDbBackup,
  hasSqliteHeader,
  InvalidSnapshotError,
  listDbBackups,
  pruneDbSnapshots,
  resolveBackupPath,
  restoreDbBackup,
  validateSqliteSnapshot,
} from "./backup-restore";

// Fresh file-backed DB per case (migrations + fsync); a loaded run exceeds bun's 5s default.
setDefaultTimeout(30_000,);

try {
  createLogger({ level: "error", },);
} catch {
  /* already initialized */
}

// Resource contract: every test owns a fresh mkdtempSync dir and file DB;
// afterEach closes the live handle and removes the dir. No shared paths.
function makeDb(filePath: string,): Database {
  const db = new Database(filePath,);
  db.exec(
    "CREATE TABLE kysely_migration (name TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, completed INTEGER NOT NULL);",
  );

  db.exec("INSERT INTO kysely_migration (name, timestamp, completed) VALUES ('001_init', 1, 1);",);
  db.exec("CREATE TABLE chats (id TEXT PRIMARY KEY);",);
  db.exec("CREATE TABLE messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id));",);
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL);",);
  return db;
}

function insertUser(db: Database, id: number, name: string,): void {
  db.prepare("INSERT INTO users (id, name) VALUES (?, ?)",).run(id, name,);
}

function readUsers(filePath: string,): Array<{ id: number; name: string }> {
  const db = new Database(filePath, { readonly: true, },);
  try {
    return db.query("SELECT id, name FROM users ORDER BY id",).all() as Array<{ id: number; name: string }>;
  } finally {
    db.close();
  }
}

describe("db backup/restore service", () => {
  let dir: string;
  let livePath: string;
  let db: Database;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "db-backup-test-",),);
    livePath = path.join(dir, "live", "live.db",);
    mkdirSync(path.dirname(livePath,), { recursive: true, },);
    db = makeDb(livePath,);
  },);

  afterEach(() => {
    try {
      db.close();
    } catch { /* closed by restoreDbBackup in that test */ }

    rmSync(dir, { recursive: true, force: true, },);
  },);

  test("createDbBackup writes a snapshot that opens with expected tables and rows", async () => {
    insertUser(db, 1, "ada",);
    insertUser(db, 2, "grace",);

    const result = await createDbBackup({ sqlite: db, dir, },);

    expect(existsSync(result.path,),).toBe(true,);
    expect(result.name,).toMatch(/^loop-lore-.*\.db$/,);
    expect(result.sizeBytes,).toBeGreaterThan(0,);
    expect(readUsers(result.path,),).toEqual([
      { id: 1, name: "ada", },
      { id: 2, name: "grace", },
    ],);

    // Snapshot is independent: rows added after the backup are not in it.
    insertUser(db, 3, "linus",);
    expect(readUsers(result.path,).length,).toBe(2,);
  });

  test("hasSqliteHeader accepts a real db and rejects text/truncated files", () => {
    insertUser(db, 1, "ada",);
    const backup = path.join(dir, "snapshot.db",);
    db.prepare("VACUUM INTO ?",).run(backup,);
    expect(hasSqliteHeader(backup,),).toBe(true,);

    const text = path.join(dir, "not-a-db.db",);
    writeFileSync(text, "definitely not a sqlite database",);
    expect(hasSqliteHeader(text,),).toBe(false,);

    const truncated = path.join(dir, "truncated.db",);
    writeFileSync(truncated, "SQL",);
    expect(hasSqliteHeader(truncated,),).toBe(false,);

    expect(hasSqliteHeader(path.join(dir, "missing.db",),),).toBe(false,);
  });

  test("listDbBackups returns name/size/mtime sorted ascending, ignoring junk", async () => {
    expect(listDbBackups(dir,),).toEqual([],);
    writeFileSync(path.join(dir, "notes.txt",), "ignored",);
    const first = await createDbBackup({ sqlite: db, dir, now: new Date("2026-01-01T00:00:00Z",), },);
    const second = await createDbBackup({ sqlite: db, dir, now: new Date("2026-01-02T00:00:00Z",), },);
    const listed = listDbBackups(dir,);
    expect(listed.map((b,) => b.name),).toEqual([first.name, second.name,],);
    for (const entry of listed) {
      expect(entry.sizeBytes,).toBeGreaterThan(0,);
      expect(Number.isNaN(Date.parse(entry.modifiedAt,),),).toBe(false,);
    }
  });

  test("resolveBackupPath rejects traversal, separators and missing files", () => {
    for (
      const bad of [
        "../escape.db",
        "sub/dir.db",
        "/etc/passwd",
        "sub\\escape.db",
        "a..b.db",
        "nope.db",
      ]
    ) {
      expect(() => resolveBackupPath(dir, bad,)).toThrow();
    }

    const created = path.join(dir, "ok.db",);
    writeFileSync(created, "x",);
    expect(resolveBackupPath(dir, "ok.db",),).toBe(created,);
  });

  test("resolveBackupPath rejects a symlink that escapes the backup directory", () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), "db-backup-outside-",),);
    try {
      const secret = path.join(outside, "secret.db",);
      writeFileSync(secret, "outside data",);
      symlinkSync(secret, path.join(dir, "link.db",),);
      expect(() => resolveBackupPath(dir, "link.db",)).toThrow(/Invalid backup name/,);
    } finally {
      rmSync(outside, { recursive: true, force: true, },);
    }
  });

  test("pruneDbSnapshots keeps the newest files and deletes the rest", () => {
    const pruneDir = mkdtempSync(path.join(os.tmpdir(), "db-snap-prune-",),);
    try {
      for (let i = 0; i < 4; i += 1) {
        const file = path.join(pruneDir, `snap-${i}.db`,);
        writeFileSync(file, "x",);
        const when = new Date(2026, 0, i + 1,).getTime();
        utimesSync(file, when, when,);
      }

      expect(pruneDbSnapshots(pruneDir, 2,),).toBe(2,);
      expect(readdirSync(pruneDir,).sort(),).toEqual(["snap-2.db", "snap-3.db",],);
      expect(pruneDbSnapshots(pruneDir, 0,),).toBe(2,);
      expect(readdirSync(pruneDir,),).toEqual([],);
    } finally {
      rmSync(pruneDir, { recursive: true, force: true, },);
    }
  });

  test("restoreDbBackup replaces the live file with the snapshot after close", async () => {
    insertUser(db, 1, "original",);
    const backup = await createDbBackup({ sqlite: db, dir, },);

    // Live db moves on after the backup was taken.
    insertUser(db, 2, "post-backup",);
    const otherDir = mkdtempSync(path.join(os.tmpdir(), "db-restore-test-",),);
    try {
      const otherLive = path.join(otherDir, "live.db",);
      const otherDb = makeDb(otherLive,);
      insertUser(otherDb, 99, "to-be-replaced",);

      let closed = false;
      const result = await restoreDbBackup({
        backupPath: backup.path,
        livePath: otherLive,
        sqlite: otherDb,
        dir,
        closeDb: async () => {
          closed = true;
          otherDb.close();
        },
      },);

      expect(closed,).toBe(true,);
      expect(result.preRestoreBackup,).toMatch(/\.db$/,);
      // Live file now holds the snapshot's data, not the pre-restore rows.
      expect(readUsers(otherLive,),).toEqual([{ id: 1, name: "original", },],);
      // Rollback snapshot of the replaced state exists in the backup dir.
      const preRestore = path.join(dir, result.preRestoreBackup,);
      expect(hasSqliteHeader(preRestore,),).toBe(true,);
      expect(readUsers(preRestore,),).toEqual([{ id: 99, name: "to-be-replaced", },],);
    } finally {
      rmSync(otherDir, { recursive: true, force: true, },);
    }
  });

  test("restoreDbBackup leaves the live DB usable when the snapshot copy fails", async () => {
    insertUser(db, 1, "original",);
    const backup = await createDbBackup({ sqlite: db, dir, },);
    const otherDir = mkdtempSync(path.join(os.tmpdir(), "db-restore-fail-",),);
    try {
      const otherLive = path.join(otherDir, "live.db",);
      const otherDb = makeDb(otherLive,);
      insertUser(otherDb, 2, "still-here",);
      // A directory at the deterministic temp path makes the copy fail before close.
      mkdirSync(`${otherLive}.restore-tmp`,);

      let closed = false;
      await expect(restoreDbBackup({
        backupPath: backup.path,
        livePath: otherLive,
        sqlite: otherDb,
        dir,
        closeDb: async () => {
          closed = true;
          otherDb.close();
        },
      },),).rejects.toThrow();

      expect(closed,).toBe(false,);
      insertUser(otherDb, 3, "after-failure",);
      expect(readUsers(otherLive,),).toEqual([
        { id: 2, name: "still-here", },
        { id: 3, name: "after-failure", },
      ],);

      otherDb.close();
    } finally {
      rmSync(otherDir, { recursive: true, force: true, },);
    }
  });

  test("restoreDbBackup overwrites a stale temp file on success", async () => {
    insertUser(db, 1, "original",);
    const backup = await createDbBackup({ sqlite: db, dir, },);
    const otherDir = mkdtempSync(path.join(os.tmpdir(), "db-restore-stale-",),);
    try {
      const otherLive = path.join(otherDir, "live.db",);
      const otherDb = makeDb(otherLive,);
      writeFileSync(`${otherLive}.restore-tmp`, "stale",);

      await restoreDbBackup({
        backupPath: backup.path,
        livePath: otherLive,
        sqlite: otherDb,
        dir,
        closeDb: async () => {
          otherDb.close();
        },
      },);

      expect(existsSync(`${otherLive}.restore-tmp`,),).toBe(false,);
      expect(readUsers(otherLive,),).toEqual([{ id: 1, name: "original", },],);
    } finally {
      rmSync(otherDir, { recursive: true, force: true, },);
    }
  });

  test("restoreDbBackup refuses non-sqlite targets without touching live data", async () => {
    insertUser(db, 1, "safe",);
    const fake = path.join(dir, "fake.db",);
    writeFileSync(fake, "not sqlite",);
    await expect(restoreDbBackup({
      backupPath: fake,
      livePath,
      sqlite: db,
      dir,
      closeDb: async () => undefined,
    },),).rejects.toThrow(/not a SQLite database/,);

    expect(readUsers(livePath,),).toEqual([{ id: 1, name: "safe", },],);
  });

  test("restoreDbBackup rejects a header-valid empty-schema snapshot before touching live data", async () => {
    insertUser(db, 1, "safe",);
    const before = readFileSync(livePath,);
    const empty = path.join(dir, "empty-schema.db",);
    const emptyDb = new Database(empty,);
    emptyDb.exec("PRAGMA user_version = 1;",); // header written, no user tables
    emptyDb.close();
    expect(hasSqliteHeader(empty,),).toBe(true,);

    let closed = false;
    await expect(restoreDbBackup({
      backupPath: empty,
      livePath,
      sqlite: db,
      dir,
      closeDb: async () => {
        closed = true;
      },
    },),).rejects.toThrow(/no user tables/,);

    expect(closed,).toBe(false,);
    expect(readFileSync(livePath,),).toEqual(before,);
  });

  test("restoreDbBackup rejects a header-valid corrupt snapshot before touching live data", async () => {
    insertUser(db, 1, "safe",);
    const before = readFileSync(livePath,);
    const valid = await createDbBackup({ sqlite: db, dir, },);
    const bytes = readFileSync(valid.path,);
    // Corrupt page-1 content past the 16-byte magic header.
    for (let i = 100; i < 160; i += 1) { bytes[i] = 0xff; }
    const corrupt = path.join(dir, "corrupt.db",);
    writeFileSync(corrupt, bytes,);

    expect(hasSqliteHeader(corrupt,),).toBe(true,);
    await expect(restoreDbBackup({
      backupPath: corrupt,
      livePath,
      sqlite: db,
      dir,
      closeDb: async () => {
        throw new Error("closeDb must not run",);
      },
    },),).rejects.toThrow(/Snapshot/,);

    expect(readFileSync(livePath,),).toEqual(before,);
  });

  test("validateSqliteSnapshot reports a path-free InvalidSnapshotError for a schema-less snapshot", () => {
    const empty = path.join(dir, "validator-empty.db",);
    const emptyDb = new Database(empty,);
    emptyDb.exec("PRAGMA user_version = 1;",);
    emptyDb.close();

    expect(() => validateSqliteSnapshot(empty,)).toThrow(InvalidSnapshotError,);
    expect(() => validateSqliteSnapshot(empty,)).toThrow(/no user tables/,);
  });

  test("validateSqliteSnapshot rejects a header-valid foreign SQLite database", () => {
    const foreign = path.join(dir, "foreign.db",);
    const foreignDb = new Database(foreign,);
    foreignDb.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);",);
    foreignDb.close();

    expect(() => validateSqliteSnapshot(foreign,)).toThrow(InvalidSnapshotError,);
    expect(() => validateSqliteSnapshot(foreign,)).toThrow(/loop-lore database/,);
  });

  test("validateSqliteSnapshot rejects an OpenWebUI-shaped database with actionable message", () => {
    const owui = path.join(dir, "webui.db",);
    const owuiDb = new Database(owui,);
    owuiDb.exec("CREATE TABLE alembic_version (version_num TEXT NOT NULL);",);
    owuiDb.exec("CREATE TABLE chat (id TEXT PRIMARY KEY);",);
    owuiDb.exec("CREATE TABLE chat_message (id TEXT PRIMARY KEY);",);
    owuiDb.close();

    expect(() => validateSqliteSnapshot(owui,)).toThrow(InvalidSnapshotError,);
    expect(() => validateSqliteSnapshot(owui,)).toThrow(/OpenWebUI database/,);
    expect(() => validateSqliteSnapshot(owui,)).toThrow(/extractor\/import flow/,);
  });

  test("restoreDbBackup refuses an OpenWebUI snapshot without touching live data", async () => {
    insertUser(db, 1, "safe",);
    const before = readFileSync(livePath,);
    const owui = path.join(dir, "webui-restore.db",);
    const owuiDb = new Database(owui,);
    owuiDb.exec("CREATE TABLE alembic_version (version_num TEXT NOT NULL);",);
    owuiDb.exec("CREATE TABLE chat (id TEXT PRIMARY KEY);",);
    owuiDb.exec("CREATE TABLE auth (id TEXT PRIMARY KEY);",);
    owuiDb.close();

    let closed = false;
    await expect(restoreDbBackup({
      backupPath: owui,
      livePath,
      sqlite: db,
      dir,
      closeDb: async () => {
        closed = true;
      },
    },),).rejects.toThrow(/OpenWebUI database/,);

    expect(closed,).toBe(false,);
    expect(readFileSync(livePath,),).toEqual(before,);
  });

  test("restoreDbBackup checkpoints WAL and keeps live DB intact when closeDb fails before rename", async () => {
    insertUser(db, 1, "original",);
    const backup = await createDbBackup({ sqlite: db, dir, },);

    const otherDir = mkdtempSync(path.join(os.tmpdir(), "db-restore-crash-",),);
    try {
      const otherLive = path.join(otherDir, "live.db",);
      const otherDb = makeDb(otherLive,);
      otherDb.exec("PRAGMA journal_mode = WAL;",);
      otherDb.exec("PRAGMA wal_autocheckpoint = 0;",);
      insertUser(otherDb, 99, "wal-row",);

      let sawTempValid = false;
      let sawLiveIntact = false;
      await expect(restoreDbBackup({
        backupPath: backup.path,
        livePath: otherLive,
        sqlite: otherDb,
        dir,
        closeDb: async () => {
          // Temp must be durable/valid before close; live DB still present.
          sawTempValid = hasSqliteHeader(`${otherLive}.restore-tmp`,);
          sawLiveIntact = hasSqliteHeader(otherLive,);
          throw new Error("simulated crash after checkpoint",);
        },
      },),).rejects.toThrow(/simulated crash/,);

      expect(sawTempValid,).toBe(true,);
      expect(sawLiveIntact,).toBe(true,);
      // closeDb threw before sidecar removal/rename: live DB file is intact and
      // checkpointed, so committed rows survive even without -wal.
      otherDb.close();
      expect(readUsers(otherLive,),).toEqual([{ id: 99, name: "wal-row", },],);
      // Restore did not swap in the snapshot.
      expect(existsSync(`${otherLive}.restore-tmp`,),).toBe(true,);
    } finally {
      rmSync(otherDir, { recursive: true, force: true, },);
    }
  });

  test("restoreDbBackup removes stale WAL sidecars and does not apply them to restored DB", async () => {
    insertUser(db, 1, "original",);
    const backup = await createDbBackup({ sqlite: db, dir, },);

    const otherDir = mkdtempSync(path.join(os.tmpdir(), "db-restore-wal-",),);
    try {
      const otherLive = path.join(otherDir, "live.db",);
      const otherDb = makeDb(otherLive,);
      otherDb.exec("PRAGMA journal_mode = WAL;",);
      otherDb.exec("PRAGMA wal_autocheckpoint = 0;",);
      insertUser(otherDb, 99, "wal-only",);
      expect(existsSync(`${otherLive}-wal`,),).toBe(true,);

      await restoreDbBackup({
        backupPath: backup.path,
        livePath: otherLive,
        sqlite: otherDb,
        dir,
        closeDb: async () => {
          otherDb.close();
        },
      },);

      expect(readUsers(otherLive,),).toEqual([{ id: 1, name: "original", },],);
      expect(existsSync(`${otherLive}-wal`,),).toBe(false,);
      expect(existsSync(`${otherLive}-shm`,),).toBe(false,);
    } finally {
      rmSync(otherDir, { recursive: true, force: true, },);
    }
  });

  test("concurrent createDbBackup calls produce distinct valid snapshots (no name collision)", async () => {
    insertUser(db, 1, "ada",);
    const results = await Promise.all(Array.from({ length: 8, }, () => createDbBackup({ sqlite: db, dir, },),),);
    const names = new Set(results.map((r,) => r.name),);
    expect(names.size,).toBe(8,);
    for (const r of results) {
      expect(hasSqliteHeader(r.path,),).toBe(true,);
      expect(existsSync(r.path,),).toBe(true,);
      expect(readUsers(r.path,),).toEqual([{ id: 1, name: "ada", },],);
    }
  });

  test("createDbBackup leaves no .tmp file behind on success", async () => {
    insertUser(db, 1, "ada",);
    await createDbBackup({ sqlite: db, dir, },);
    const files = readdirSync(dir,);
    expect(files.some((f,) => f.endsWith(".tmp",)),).toBe(false,);
    expect(files.filter((f,) => f.endsWith(".db",)).length,).toBe(1,);
  });

  test("pruneDbSnapshots ignores .tmp in-flight files so keepSnapshots=1 keeps valid snapshot", () => {
    const pruneDir = mkdtempSync(path.join(os.tmpdir(), "db-snap-inflight-",),);
    try {
      const good = path.join(pruneDir, "good.db",);
      writeFileSync(good, "x",);
      const old = new Date(2026, 0, 1,).getTime() / 1000;
      utimesSync(good, old, old,);
      // Newer in-flight temp must be invisible to prune.
      const inflight = path.join(pruneDir, "good2.db.tmp",);
      writeFileSync(inflight, "partial",);
      const newer = new Date(2026, 0, 2,).getTime() / 1000;
      utimesSync(inflight, newer, newer,);

      expect(pruneDbSnapshots(pruneDir, 1,),).toBe(0,);
      expect(existsSync(good,),).toBe(true,);
      expect(existsSync(inflight,),).toBe(true,);
    } finally {
      rmSync(pruneDir, { recursive: true, force: true, },);
    }
  });
});
