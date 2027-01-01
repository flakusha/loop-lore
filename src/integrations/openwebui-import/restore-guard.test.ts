// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { OpenWebUiImportError, } from "./redaction";
import {
  assertNotOpenWebUiRestoreTarget,
  detectOpenWebUiRestoreTarget,
  OPENWEBUI_RESTORE_REFUSAL_MESSAGE,
} from "./restore-guard";

setDefaultTimeout(30_000,);

function makeTmpRoot(): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, "s10-",),);
}

function makeOpenWebUiDb(dbPath: string,): void {
  const db = new Database(dbPath,);
  try {
    db.exec(`
      CREATE TABLE alembic_version (version_num TEXT NOT NULL);
      INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');
      CREATE TABLE chat (id TEXT PRIMARY KEY, title TEXT);
      CREATE TABLE chat_message (id TEXT PRIMARY KEY, chat_id TEXT, content TEXT);
      CREATE TABLE auth (id TEXT PRIMARY KEY, email TEXT, password TEXT);
    `,);
  } finally {
    db.close();
  }
}

function makeLoopLoreLikeDb(dbPath: string,): void {
  const db = new Database(dbPath,);
  try {
    db.exec(`
      CREATE TABLE kysely_migration (name TEXT PRIMARY KEY, timestamp TEXT NOT NULL);
      INSERT INTO kysely_migration (name, timestamp) VALUES ('001_init', '2026-01-01');
      CREATE TABLE chats (id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE messages (id TEXT PRIMARY KEY, chat_id TEXT, content TEXT);
    `,);
  } finally {
    db.close();
  }
}

describe("openwebui restore-target guard", () => {
  let dir: string;
  const openDbs: Database[] = [];

  afterEach(() => {
    for (const db of openDbs.splice(0,)) {
      try {
        db.close();
      } catch { /* already closed */ }
    }

    if (dir) { fs.rmSync(dir, { recursive: true, force: true, },); }
  },);

  test("detects OpenWebUI signature (alembic_version + chat_message/chat/auth)", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    makeOpenWebUiDb(dbPath,);

    const detection = detectOpenWebUiRestoreTarget(dbPath,);
    expect(detection.isOpenWebUiDb,).toBe(true,);
    expect(detection.hasAlembicVersion,).toBe(true,);
    expect(detection.matchedTables,).toEqual(["chat_message", "chat", "auth",],);
    expect(detection.reasons.join("\n",),).toContain("alembic_version",);
    expect(detection.reasons.join("\n",),).toContain("chat_message",);
    expect(detection.reasons.join("\n",),).toContain("chat table",);
    expect(detection.reasons.join("\n",),).toContain("auth table",);
    expect(detection.nameHint,).toBe(true,);
  });

  test("detects when alembic_version + one signature table are present", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "source.db",);
    const db = new Database(dbPath,);
    try {
      db.exec(`
        CREATE TABLE alembic_version (version_num TEXT NOT NULL);
        CREATE TABLE chat_message (id TEXT PRIMARY KEY);
      `,);
    } finally {
      db.close();
    }

    const detection = detectOpenWebUiRestoreTarget(dbPath,);
    expect(detection.isOpenWebUiDb,).toBe(true,);
    expect(detection.matchedTables,).toEqual(["chat_message",],);
  });

  test("name hint alone is not authoritative", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    makeLoopLoreLikeDb(dbPath,);

    const detection = detectOpenWebUiRestoreTarget(dbPath,);
    expect(detection.nameHint,).toBe(true,);
    expect(detection.isOpenWebUiDb,).toBe(false,);
  });

  test("webui.db* name hint is reported but non-webui signature does not trigger", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db.backup",);
    const db = new Database(dbPath,);
    try {
      db.exec("CREATE TABLE notes (id TEXT PRIMARY KEY);",);
    } finally {
      db.close();
    }

    const detection = detectOpenWebUiRestoreTarget(dbPath,);
    expect(detection.nameHint,).toBe(true,);
    expect(detection.isOpenWebUiDb,).toBe(false,);
    expect(detection.reasons.join("\n",),).toContain("name hint",);
  });

  test("does not flag a loop-lore DB snapshot", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "loop-lore-2026.db",);
    makeLoopLoreLikeDb(dbPath,);

    const detection = detectOpenWebUiRestoreTarget(dbPath,);
    expect(detection.isOpenWebUiDb,).toBe(false,);
    expect(detection.hasAlembicVersion,).toBe(false,);
    expect(detection.matchedTables,).toEqual([],);
  });

  test("does not flag an empty sqlite DB", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "empty.db",);
    const db = new Database(dbPath,);
    db.close();

    expect(detectOpenWebUiRestoreTarget(dbPath,).isOpenWebUiDb,).toBe(false,);
  });

  test("assertNotOpenWebUiRestoreTarget throws actionable extractor message", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    makeOpenWebUiDb(dbPath,);

    expect(() => assertNotOpenWebUiRestoreTarget(dbPath,)).toThrow(OpenWebUiImportError,);
    expect(() => assertNotOpenWebUiRestoreTarget(dbPath,)).toThrow(/OpenWebUI extractor/,);
    expect(() => assertNotOpenWebUiRestoreTarget(dbPath,)).toThrow(/not.*restore snapshot/i,);
    expect(() => assertNotOpenWebUiRestoreTarget(dbPath,)).toThrow(/\/api\/admin\/db\/restore/,);
    expect(() => assertNotOpenWebUiRestoreTarget(dbPath,)).toThrow(/alembic_version/,);
  });

  test("assertion includes context and evidence when provided", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    makeOpenWebUiDb(dbPath,);

    try {
      assertNotOpenWebUiRestoreTarget(dbPath, "loop-lore db restore",);
      throw new Error("expected throw",);
    } catch (err) {
      expect(err,).toBeInstanceOf(OpenWebUiImportError,);
      const msg = (err as Error).message;
      expect(msg,).toContain("loop-lore db restore",);
      expect(msg,).toContain("Detected:",);
      expect(msg,).toContain("chat_message table",);
      expect(msg,).toContain(OPENWEBUI_RESTORE_REFUSAL_MESSAGE,);
    }
  });

  test("assertNotOpenWebUiRestoreTarget is a no-op for non-OpenWebUI DB", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "loop-lore.db",);
    makeLoopLoreLikeDb(dbPath,);

    expect(() => assertNotOpenWebUiRestoreTarget(dbPath, "restore",)).not.toThrow();
  });

  test("accepts an open Database instance", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    makeOpenWebUiDb(dbPath,);
    const db = new Database(dbPath, { readonly: true, },);
    openDbs.push(db,);

    const detection = detectOpenWebUiRestoreTarget(db,);
    expect(detection.isOpenWebUiDb,).toBe(true,);
    expect(() => assertNotOpenWebUiRestoreTarget(db,)).toThrow(/OpenWebUI extractor/,);
  });

  test("missing path throws actionable OpenWebUiImportError", () => {
    dir = makeTmpRoot();
    const missing = path.join(dir, "nope.db",);
    expect(() => detectOpenWebUiRestoreTarget(missing,)).toThrow(OpenWebUiImportError,);
    expect(() => detectOpenWebUiRestoreTarget(missing,)).toThrow(/does not exist/,);
  });
});
