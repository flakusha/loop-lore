// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  collectOpenWebUiCounts,
  countOpenWebUiSkippedSecrets,
  defaultRedactHomePath,
  detectOpenWebUiSchema,
  inspectSourceDbFiles,
  isDeniedConfigKey,
  isDeniedSecretColumn,
  isDeniedSecretTable,
  omitDeniedColumns,
  openReadOnlySqlite,
  OPENWEBUI_PROBE_TABLES,
  OpenWebUiImportError,
  readOpenWebUiSource,
  redactHomePath,
  redactManifestPaths,
  resolvePathWithinRoot,
  resolveSourceRoot,
  snapshotOpenWebUiDb,
} from "./index";

setDefaultTimeout(30_000,);

function makeTmpRoot(): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, "case-",),);
}

function makeOpenWebUiFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');

    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      chat TEXT,
      meta TEXT,
      folder_id TEXT,
      current_message_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO chat (id, user_id, title, chat, current_message_id, created_at, updated_at)
    VALUES (
      'chat-1',
      'user-1',
      'Test chat',
      '{"id":"chat-1","title":"Test chat","models":["llama3"],"params":{"system":"hi"},"files":[],"tags":[],"timestamp":1710000000}',
      'msg-2',
      1710000000,
      1710000001
    );
    INSERT INTO chat (id, user_id, title, chat, current_message_id, created_at, updated_at)
    VALUES (
      'chat-2',
      'user-1',
      'Second chat',
      '{"id":"chat-2","title":"Second chat","models":["llama3"],"params":{},"tags":[]}',
      'msg-3',
      1710000100,
      1710000101
    );

    CREATE TABLE chat_message (
      id TEXT PRIMARY KEY,
      chat_id TEXT,
      role TEXT,
      parent_id TEXT,
      content TEXT,
      model_id TEXT,
      created_at INTEGER
    );
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, model_id, created_at)
    VALUES ('msg-1', 'chat-1', 'user', NULL, '"hello"', NULL, 1710000000);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, model_id, created_at)
    VALUES ('msg-2', 'chat-1', 'assistant', 'msg-1', '"world"', 'llama3', 1710000001);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, model_id, created_at)
    VALUES ('msg-3', 'chat-2', 'user', NULL, '"solo"', NULL, 1710000100);

    CREATE TABLE file (id TEXT PRIMARY KEY, user_id TEXT, filename TEXT, meta TEXT, path TEXT, hash TEXT, created_at INTEGER);
    INSERT INTO file (id, user_id, filename, path) VALUES ('file-1', 'user-1', 'img.png', '/app/backend/data/uploads/file-1_img.png');

    CREATE TABLE chat_file (id TEXT PRIMARY KEY, chat_id TEXT, file_id TEXT, message_id TEXT);
    INSERT INTO chat_file (id, chat_id, file_id, message_id) VALUES ('cf-1', 'chat-1', 'file-1', 'msg-1');

    CREATE TABLE folder (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT, user_id TEXT);
    INSERT INTO folder (id, parent_id, name, user_id) VALUES ('folder-1', NULL, 'Folder', 'user-1');

    CREATE TABLE tag (id TEXT PRIMARY KEY, name TEXT, user_id TEXT);
    INSERT INTO tag (id, name, user_id) VALUES ('tag-1', 'science', 'user-1');

    CREATE TABLE resource_tag (resource_type TEXT, resource_id TEXT, tag_id TEXT, user_id TEXT);
    INSERT INTO resource_tag (resource_type, resource_id, tag_id, user_id) VALUES ('chat', 'chat-1', 'tag-1', 'user-1');

    CREATE TABLE model (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, meta TEXT, params TEXT);
    INSERT INTO model (id, user_id, name, meta, params) VALUES ('model-1', 'user-1', 'Llama 3', '{}', '{}');

    CREATE TABLE memory (id TEXT PRIMARY KEY, user_id TEXT, content TEXT, created_at INTEGER);
    INSERT INTO memory (id, user_id, content, created_at) VALUES ('mem-1', 'user-1', 'remember this', 1710000000);

    CREATE TABLE note (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, data TEXT, created_at INTEGER);
    INSERT INTO note (id, user_id, title, data, created_at) VALUES ('note-1', 'user-1', 'Note', '{"content":"hello"}', 1710000000);

    CREATE TABLE prompt (command TEXT PRIMARY KEY, user_id TEXT, name TEXT, content TEXT);
    INSERT INTO prompt (command, user_id, name, content) VALUES ('/hello', 'user-1', 'Hello', 'Say hello');

    CREATE TABLE tool (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, content TEXT);
    INSERT INTO tool (id, user_id, name, content) VALUES ('tool-1', 'user-1', 'Tool', 'def run(): pass');

    CREATE TABLE function (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, content TEXT);
    INSERT INTO function (id, user_id, name, content) VALUES ('fn-1', 'user-1', 'Fn', 'def pipe(): pass');

    CREATE TABLE config (id INTEGER PRIMARY KEY, data TEXT);
    INSERT INTO config (id, data) VALUES (1, '{"version":0}');
  `,);

  return db;
}

function makeLegacyChatBlobFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('old_version');
    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      chat TEXT
    );
    INSERT INTO chat (id, user_id, title, chat)
    VALUES ('chat-1', 'user-1', 'Legacy', '{"history":{"messages":{"m1":{"id":"m1","role":"user","content":"hi"}},"currentId":"m1"},"messages":[]}');
  `,);

  return db;
}

describe("openwebui import source reader", () => {
  let dir: string;
  const openDbs: Database[] = [];

  beforeEach(() => {
    dir = makeTmpRoot();
  },);

  afterEach(() => {
    for (const db of openDbs.splice(0,)) {
      try {
        db.close();
      } catch { /* already closed */ }
    }

    fs.rmSync(dir, { recursive: true, force: true, },);
  },);

  test("snapshots WAL DB safely and does not mutate source files", () => {
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const sourceDbPath = path.join(sourceRoot, "webui.db",);

    // Create a real WAL-mode DB and keep writer open so -wal exists.
    const writer = new Database(sourceDbPath,);
    openDbs.push(writer,);
    writer.exec("PRAGMA journal_mode=WAL;",);
    writer.exec(`
      CREATE TABLE alembic_version (version_num TEXT NOT NULL);
      INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');
      CREATE TABLE chat (id TEXT PRIMARY KEY, chat TEXT);
      INSERT INTO chat (id, chat) VALUES ('c1', '{\"id\":\"c1\",\"title\":\"t\"}');
      CREATE TABLE chat_message (id TEXT PRIMARY KEY, chat_id TEXT, content TEXT);
      INSERT INTO chat_message (id, chat_id, content) VALUES ('m1', 'c1', '"hi"');
    `,);

    const walPath = path.join(sourceRoot, "webui.db-wal",);
    const shmPath = path.join(sourceRoot, "webui.db-shm",);
    expect(fs.existsSync(walPath,),).toBe(true,);
    expect(fs.existsSync(shmPath,),).toBe(true,);

    const beforeDb = fs.readFileSync(sourceDbPath,);
    const beforeWal = fs.readFileSync(walPath,);

    const snapshot = snapshotOpenWebUiDb(sourceRoot, { tmpDir: path.join(dir, "tmp",), },);
    try {
      expect(fs.existsSync(snapshot.snapshotPath,),).toBe(true,);
      expect(snapshot.snapshotPath,).not.toBe(sourceDbPath,);
      expect(snapshot.warnings.join("\n",),).toContain("WAL detected",);

      // Source data files unchanged (SHM may be touched by SQLite WAL readers).
      expect(fs.readFileSync(sourceDbPath,).equals(beforeDb,),).toBe(true,);
      expect(fs.readFileSync(walPath,).equals(beforeWal,),).toBe(true,);

      // Snapshot is readable and has expected rows.
      const snapDb = new Database(snapshot.snapshotPath, { readonly: true, },);
      try {
        const rows = snapDb.query<{ count: number }, []>("SELECT COUNT(*) as count FROM chat_message",).get();
        expect(rows?.count,).toBe(1,);
      } finally {
        snapDb.close();
      }
    } finally {
      snapshot.cleanup();
    }

    expect(fs.existsSync(snapshot.snapshotPath,),).toBe(false,);
  });

  test("missing DB fails with actionable error", () => {
    const sourceRoot = path.join(dir, "empty-source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);

    expect(() => snapshotOpenWebUiDb(sourceRoot, { tmpDir: path.join(dir, "tmp",), },)).toThrow(OpenWebUiImportError,);
    expect(() => snapshotOpenWebUiDb(sourceRoot, { tmpDir: path.join(dir, "tmp",), },)).toThrow(/webui\.db/,);
    expect(() => snapshotOpenWebUiDb(sourceRoot, { tmpDir: path.join(dir, "tmp",), },)).toThrow(/missing/,);
  });

  test("missing source root fails with actionable error", () => {
    const missing = path.join(dir, "nope",);
    expect(() => snapshotOpenWebUiDb(missing,)).toThrow(OpenWebUiImportError,);
    expect(() => snapshotOpenWebUiDb(missing,)).toThrow(/does not exist/,);
  });

  test("partial WAL/SHM sidecar fails with actionable error", () => {
    const sourceRoot = path.join(dir, "partial",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const db = makeOpenWebUiFixtureDb(path.join(sourceRoot, "webui.db",),);
    db.close();
    // WAL present but SHM missing => partial/copy hazard.
    fs.writeFileSync(path.join(sourceRoot, "webui.db-wal",), "fake-wal",);
    expect(() => snapshotOpenWebUiDb(sourceRoot, { tmpDir: path.join(dir, "tmp",), },)).toThrow(
      OpenWebUiImportError,
    );

    expect(() => snapshotOpenWebUiDb(sourceRoot, { tmpDir: path.join(dir, "tmp",), },)).toThrow(
      /webui\.db-shm/,
    );
  });

  test("schema detection classifies normalized_chat_message and chat_blob_history", () => {
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const sourceDbPath = path.join(sourceRoot, "webui.db",);
    const db = makeOpenWebUiFixtureDb(sourceDbPath,);
    db.close();

    const result = readOpenWebUiSource(sourceRoot, {
      tmpDir: path.join(dir, "tmp",),
      redactHomePath: null,
    },);

    try {
      expect(result.manifest.features.normalized_chat_message,).toBe(true,);
      expect(result.manifest.features.chat_blob_history,).toBe(false,);
      expect(result.manifest.alembicVersion,).toBe("3b7e1c9a5f20",);
    } finally {
      result.cleanup();
    }
  });

  test("legacy history/messages blob is detected as chat_blob_history", () => {
    const sourceRoot = path.join(dir, "legacy",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const sourceDbPath = path.join(sourceRoot, "webui.db",);
    const db = makeLegacyChatBlobFixtureDb(sourceDbPath,);
    db.close();

    const result = readOpenWebUiSource(sourceRoot, {
      tmpDir: path.join(dir, "tmp",),
      redactHomePath: null,
    },);

    try {
      expect(result.manifest.features.normalized_chat_message,).toBe(false,);
      expect(result.manifest.features.chat_blob_history,).toBe(true,);
    } finally {
      result.cleanup();
    }
  });

  test("manifest has expected keys/counts and no denied secrets/path leaks", () => {
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const sourceDbPath = path.join(sourceRoot, "webui.db",);
    const db = makeOpenWebUiFixtureDb(sourceDbPath,);
    db.close();

    // Use the case dir as the redaction root so redaction is always exercised.
    const redactRoot = dir;
    const result = readOpenWebUiSource(sourceRoot, {
      tmpDir: path.join(dir, "tmp",),
      redactHomePath: redactRoot,
    },);

    try {
      const m = result.manifest;
      expect(Object.keys(m,).sort(),).toEqual(
        [
          "alembicVersion",
          "counts",
          "dbSnapshotPath",
          "features",
          "skippedSecrets",
          "sourceRoot",
          "tablesPresent",
          "warnings",
        ].sort(),
      );

      expect(m.skippedSecrets,).toBe(0,);

      expect(m.tablesPresent,).toContain("chat",);
      expect(m.tablesPresent,).toContain("chat_message",);
      expect(m.tablesPresent,).toContain("file",);
      expect(m.tablesPresent,).toContain("folder",);
      expect(m.tablesPresent,).toContain("tag",);
      expect(m.tablesPresent,).toContain("config",);
      expect(m.counts.chat,).toBe(2,);
      expect(m.counts.chat_message,).toBe(3,);
      expect(m.counts.file,).toBe(1,);
      expect(m.counts.folder,).toBe(1,);
      expect(m.counts.tag,).toBe(1,);
      expect(m.counts.model,).toBe(1,);
      expect(m.counts.memory,).toBe(1,);
      expect(m.counts.note,).toBe(1,);
      expect(m.counts.prompt,).toBe(1,);
      expect(m.counts.tool,).toBe(1,);
      expect(m.counts.function,).toBe(1,);
      expect(m.counts.config,).toBe(1,);

      const serialized = JSON.stringify(m,);
      // Must not leak denied secrets.
      expect(serialized,).not.toContain("password",);
      expect(serialized,).not.toContain("api_key",);
      expect(serialized,).not.toContain("oauth_session",);
      expect(serialized,).not.toContain("auth_session",);
      expect(serialized,).not.toContain("session_stamp",);
      expect(serialized,).not.toContain("openai.api_keys",);
      // Path redaction must remove the configured home/root segment.
      expect(serialized,).not.toContain(redactRoot,);
      expect(m.sourceRoot.startsWith("~",),).toBe(true,);
      expect(m.dbSnapshotPath.startsWith("~",),).toBe(true,);
      // Real paths remain available for downstream use.
      expect(result.sourceRoot,).toContain(dir,);
      expect(result.snapshotPath,).toContain(dir,);
    } finally {
      result.cleanup();
    }
  });

  test("inspects source files and reads schema/counts through the read-only handle", () => {
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const sourceDbPath = path.join(sourceRoot, "webui.db",);
    const db = makeOpenWebUiFixtureDb(sourceDbPath,);
    db.close();

    const inspected = inspectSourceDbFiles(sourceRoot,);
    expect(inspected.sourceDbPath,).toBe(sourceDbPath,);
    expect(inspected.walExists,).toBe(false,);
    expect(inspected.shmExists,).toBe(false,);
    expect(inspected.warnings,).toEqual([],);

    const ro = openReadOnlySqlite(inspected.sourceDbPath,);
    try {
      const schema = detectOpenWebUiSchema(ro,);
      expect(schema.alembicVersion,).toBe("3b7e1c9a5f20",);
      expect(schema.tablesPresent,).toContain(OPENWEBUI_PROBE_TABLES[0],);
      expect(schema.tablesPresent,).toContain("chat",);
      expect(schema.features.normalized_chat_message,).toBe(true,);

      const counts = collectOpenWebUiCounts(ro, schema.tablesPresent,);
      expect(counts.chat,).toBe(2,);
      expect(counts.chat_message,).toBe(3,);
      expect(countOpenWebUiSkippedSecrets(ro,),).toBe(0,);
    } finally {
      ro.close();
    }
  });
});

describe("openwebui import redaction/path safety", () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTmpRoot();
  },);

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true, },);
  },);

  test("redacts home path segments", () => {
    expect(redactHomePath("/home/alice/data/webui.db", "/home/alice",),).toBe("~/data/webui.db",);
    expect(redactHomePath("nope", "/home/alice",),).toBe("nope",);
    expect(redactHomePath("/home/alice/data", null,),).toBe("/home/alice/data",);
  });

  test("denies secret tables/columns/config keys", () => {
    expect(isDeniedSecretTable("auth",),).toBe(true,);
    expect(isDeniedSecretTable("api_key",),).toBe(true,);
    expect(isDeniedSecretTable("oauth_session",),).toBe(true,);
    expect(isDeniedSecretTable("chat",),).toBe(false,);

    expect(isDeniedSecretColumn("auth", "password",),).toBe(true,);
    expect(isDeniedSecretColumn("user", "email",),).toBe(true,);
    expect(isDeniedSecretColumn("chat", "title",),).toBe(false,);

    expect(isDeniedConfigKey("openai.api_keys",),).toBe(true,);
    expect(isDeniedConfigKey("web.search.password",),).toBe(true,);
    expect(isDeniedConfigKey("web.search.token",),).toBe(true,);
    expect(isDeniedConfigKey("ui.theme",),).toBe(false,);
  });

  test("omitDeniedColumns strips denied auth/user fields", () => {
    expect(omitDeniedColumns("auth", { id: "1", email: "a@b.c", password: "hash", },),).toEqual({},);
    expect(
      omitDeniedColumns("user", { id: "1", name: "Alice", email: "a@b.c", oauth: "x", },),
    ).toEqual({ id: "1", name: "Alice", },);
  });

  test("resolvePathWithinRoot rejects traversal and symlink escape", () => {
    const root = path.join(dir, "root",);
    fs.mkdirSync(root, { recursive: true, },);
    fs.writeFileSync(path.join(root, "ok.txt",), "ok",);

    const outside = path.join(dir, "outside.txt",);
    fs.writeFileSync(outside, "secret",);
    fs.symlinkSync(outside, path.join(root, "link.txt",),);

    expect(resolvePathWithinRoot(root, "ok.txt",),).toContain("ok.txt",);
    expect(() => resolvePathWithinRoot(root, "../outside.txt",)).toThrow(OpenWebUiImportError,);
    expect(() => resolvePathWithinRoot(root, "link.txt",)).toThrow(OpenWebUiImportError,);
  });

  test("redactManifestPaths redacts nested path strings", () => {
    const redacted = redactManifestPaths(
      { sourceRoot: "/home/alice/src", nested: ["/home/alice/x", { p: "/home/alice/y", },], },
      "/home/alice",
    );

    expect(redacted,).toEqual({ sourceRoot: "~/src", nested: ["~/x", { p: "~/y", },], },);
  });

  test("default home redaction and source root resolution", () => {
    const previousHome = process.env.HOME;
    process.env.HOME = dir;
    try {
      expect(defaultRedactHomePath(),).toBe(dir,);
      expect(redactHomePath(path.join(dir, "x.db",), defaultRedactHomePath(),),).toBe("~/x.db",);
    } finally {
      if (previousHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = previousHome;
      }
    }

    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const db = makeOpenWebUiFixtureDb(path.join(sourceRoot, "webui.db",),);
    db.close();

    expect(resolveSourceRoot(sourceRoot,),).toBe(fs.realpathSync(sourceRoot,),);
    expect(resolveSourceRoot(path.join(sourceRoot, "webui.db",),),).toBe(fs.realpathSync(sourceRoot,),);
    expect(() => resolveSourceRoot(path.join(dir, "missing",),)).toThrow(OpenWebUiImportError,);
  });
});
