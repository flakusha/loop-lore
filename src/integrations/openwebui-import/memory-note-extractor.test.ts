// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  extractNoteContentText,
  extractOpenWebUiMemoriesNotes,
  extractOpenWebUiMemoriesNotesFromDb,
  extractOpenWebUiMemoriesNotesFromSnapshot,
  MEMORY_NOTE_OPT_IN_WARNING,
  MEMORY_NOTE_SENSITIVE_WARNING,
  readOpenWebUiMemoriesNotes,
  renderOpenWebUiMemoryNoteMarkdown,
} from "./memory-note-extractor";
import { memoryNoteSupport, } from "./memory-note-support";

setDefaultTimeout(30_000,);

function makeTmpRoot(): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, "s6-",),);
}

function makeFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE memory (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      updated_at INTEGER,
      created_at INTEGER,
      type TEXT DEFAULT 'context',
      path TEXT,
      meta TEXT,
      folder_id TEXT
    );
    CREATE TABLE note (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT,
      data TEXT,
      meta TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      folder_id TEXT
    );
  `,);

  const insertMemory = db.prepare(
    "INSERT INTO memory (id, user_id, content, type, path, meta, folder_id, created_at, updated_at) VALUES (?, 'u1', ?, ?, ?, ?, ?, ?, ?)",
  );

  const memories: Array<[string, string, string, string | null, string | null, string | null, number, number,]> = [
    ["m1", "Prefers concise answers.", "user", "/prefs/style", '{"source":"ui"}', "f1", 1700000001, 1700000101,],
    ["m2", "Project uses Bun and SQLite.", "context", null, null, null, 1700000002, 1700000102,],
    ["m3", "Likes dark mode.", "user", null, null, null, 1700000003, 1700000103,],
    ["m4", "Working on import feature.", "context", null, null, "f2", 1700000004, 1700000104,],
    ["m5", "Timezone is Asia/Tokyo.", "user", null, null, null, 1700000005, 1700000105,],
    ["m6", "Uses loop-lore daily.", "context", null, null, null, 1700000006, 1700000106,],
    ["m7", "Prefers explicit opt-in for sensitive data.", "user", null, null, null, 1700000007, 1700000107,],
  ];

  for (const m of memories) { insertMemory.run(...m,); }

  const insertNote = db.prepare(
    "INSERT INTO note (id, user_id, title, data, meta, folder_id, created_at, updated_at) VALUES (?, 'u1', ?, ?, ?, ?, ?, ?)",
  );

  const notes: Array<[string, string, string, string | null, string | null, number, number,]> = [
    [
      "n1",
      "Meeting notes",
      JSON.stringify({ content: "# Meeting\n\n- Discuss import plan", },),
      null,
      "f1",
      1701000001,
      1701000101,
    ],
    ["n2", "Todo", JSON.stringify({ content: "Buy milk", },), null, null, 1701000002, 1701000102,],
    [
      "n3",
      "Rich note",
      JSON.stringify({
        content: {
          type: "doc",
          content: [{
            type: "paragraph",
            content: [{ type: "text", text: "Hello", }, { type: "text", text: " world", },],
          },],
        },
      },),
      null,
      null,
      1701000003,
      1701000103,
    ],
    ["n4", "JSON fallback", JSON.stringify({ content: { foo: "bar", n: 1, }, },), null, null, 1701000004, 1701000104,],
    [
      "n5",
      "Second text",
      JSON.stringify({ content: "Plain note body", },),
      '{"pinned":true}',
      null,
      1701000005,
      1701000105,
    ],
  ];

  for (const n of notes) { insertNote.run(...n,); }

  return db;
}

describe("openwebui memory/note extractor", () => {
  const roots: string[] = [];
  const dbs: Database[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0,)) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }

    for (const root of roots.splice(0,)) {
      fs.rmSync(root, { recursive: true, force: true, },);
    }
  },);

  test("without opt-in returns zero memories/notes and warning", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    dbs.push(db,);

    const out = extractOpenWebUiMemoriesNotesFromDb(db,);

    expect(out.optIn,).toBe(false,);
    expect(out.memories,).toHaveLength(0,);
    expect(out.notes,).toHaveLength(0,);
    expect(out.warnings,).toContain(MEMORY_NOTE_OPT_IN_WARNING,);
    expect(out.warnings.some((w,) => w.includes("sensitive",)),).toBe(false,);
    expect(out.markdown,).toContain("opt_in: false",);
    expect(out.markdown,).toContain("_No memories imported._",);
  });

  test("with explicit opt-in extracts 7 memories + 5 notes with provenance and markdown", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    dbs.push(db,);

    const out = extractOpenWebUiMemoriesNotesFromDb(db, { optIn: true, },);

    expect(out.optIn,).toBe(true,);
    expect(out.memories,).toHaveLength(7,);
    expect(out.notes,).toHaveLength(5,);

    // Sensitive-content warning shown in report.
    expect(out.warnings,).toContain(MEMORY_NOTE_SENSITIVE_WARNING,);

    // Provenance includes source ids and timestamps.
    expect(out.memories[0]?.source,).toBe("openwebui",);
    expect(out.memories.map((m,) => m.sourceId),).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7",],);
    expect(out.memories[0]?.createdAt,).toBe(1700000001,);
    expect(out.memories[0]?.updatedAt,).toBe(1700000101,);
    expect(out.memories[0]?.sourceUserId,).toBe("u1",);

    expect(out.notes.map((n,) => n.sourceId),).toEqual(["n1", "n2", "n3", "n4", "n5",],);
    expect(out.notes[0]?.createdAt,).toBe(1701000001,);
    expect(out.notes[0]?.updatedAt,).toBe(1701000101,);
    expect(out.notes[0]?.sourceUserId,).toBe("u1",);

    // Memory type mapped to tags/metadata.
    const m1 = out.memories.find((m,) => m.sourceId === "m1");
    expect(m1?.memoryType,).toBe("user",);
    expect(m1?.tags,).toContain("memory_type:user",);
    expect(m1?.tags,).toContain("user",);
    const m2 = out.memories.find((m,) => m.sourceId === "m2");
    expect(m2?.memoryType,).toBe("context",);
    expect(m2?.tags,).toContain("memory_type:context",);

    // Note content extraction.
    const n1 = out.notes.find((n,) => n.sourceId === "n1");
    expect(n1?.contentText,).toContain("# Meeting",);
    expect(n1?.contentFormat,).toBe("markdown",);
    const n2 = out.notes.find((n,) => n.sourceId === "n2");
    expect(n2?.contentText,).toBe("Buy milk",);
    const n3 = out.notes.find((n,) => n.sourceId === "n3");
    expect(n3?.contentText,).toContain("Hello",);
    expect(n3?.contentText,).toContain("world",);
    const n4 = out.notes.find((n,) => n.sourceId === "n4");
    expect(n4?.contentFormat,).toBe("json",);
    expect(n4?.contentText,).toContain('"foo": "bar"',);

    // Reviewable markdown bundle.
    expect(out.markdown,).toContain("# OpenWebUI Memories/Notes Import (review bundle)",);
    expect(out.markdown,).toContain("opt_in: true",);
    expect(out.markdown,).toContain("### Memory m1",);
    expect(out.markdown,).toContain("### Note n1 - Meeting notes",);
    expect(out.markdown,).toContain("personal or sensitive data",);
  });

  test("empty and duplicate records are skipped by hash", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = new Database(dbPath,);
    dbs.push(db,);
    db.exec(`
      CREATE TABLE memory (
        id TEXT PRIMARY KEY, user_id TEXT, content TEXT, updated_at INTEGER, created_at INTEGER,
        type TEXT, path TEXT, meta TEXT, folder_id TEXT
      );
      CREATE TABLE note (
        id TEXT PRIMARY KEY, user_id TEXT, title TEXT, data TEXT, meta TEXT, created_at INTEGER, updated_at INTEGER, folder_id TEXT
      );
    `,);

    db.prepare(
      "INSERT INTO memory (id,user_id,content,type,created_at,updated_at) VALUES ('m1','u1','Same content','user',1,2)",
    ).run();

    db.prepare(
      "INSERT INTO memory (id,user_id,content,type,created_at,updated_at) VALUES ('m2','u1','Same content','user',3,4)",
    ).run();

    db.prepare(
      "INSERT INTO memory (id,user_id,content,type,created_at,updated_at) VALUES ('m3','u1','   ','user',5,6)",
    ).run();

    db.prepare(
      "INSERT INTO note (id,user_id,title,data,created_at,updated_at) VALUES ('n1','u1','A',?,1,2)",
    ).run(JSON.stringify({ content: "Same note", },),);

    db.prepare(
      "INSERT INTO note (id,user_id,title,data,created_at,updated_at) VALUES ('n2','u1','B',?,3,4)",
    ).run(JSON.stringify({ content: "Same note", },),);

    db.prepare(
      "INSERT INTO note (id,user_id,title,data,created_at,updated_at) VALUES ('n3','u1','Empty',?,5,6)",
    ).run(JSON.stringify({ content: "   ", },),);

    const out = extractOpenWebUiMemoriesNotesFromDb(db, { includeMemories: true, includeNotes: true, },);

    expect(out.memories,).toHaveLength(1,);
    expect(out.memories[0]?.sourceId,).toBe("m1",);
    expect(out.notes,).toHaveLength(1,);
    expect(out.notes[0]?.sourceId,).toBe("n1",);

    expect(out.warnings.some((w,) => w.includes("Skipped duplicate memory m2",)),).toBe(true,);
    expect(out.warnings.some((w,) => w.includes("Skipped empty memory m3",)),).toBe(true,);
    expect(out.warnings.some((w,) => w.includes("Skipped duplicate note n2",)),).toBe(true,);
    expect(out.warnings.some((w,) => w.includes("Skipped empty note n3",)),).toBe(true,);
  });

  test("snapshot path extraction works and redacts home path in content", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    db.close(); // snapshot reader/extractor opens it

    // Add a row with a home path by recreating.
    const db2 = new Database(dbPath,);
    dbs.push(db2,);
    db2.prepare(
      "INSERT INTO memory (id,user_id,content,type,created_at,updated_at,path) VALUES ('m-home','u1',?,'context',1700000008,1700000108,?)",
    ).run("Path is /home/alice/secret.txt", "/home/alice/secret.txt",);

    const fakeHome = "/home/alice";
    const out = extractOpenWebUiMemoriesNotesFromSnapshot(dbPath, { optIn: true, homePath: fakeHome, },);

    const m = out.memories.find((x,) => x.sourceId === "m-home");
    expect(m,).toBeDefined();
    expect(m?.content,).toBe("Path is ~/secret.txt",);
    expect(m?.path,).toBe("~/secret.txt",);
    expect(m?.contentHash.length,).toBe(64,);
  });

  test("renderOpenWebUiMemoryNoteMarkdown renders empty opted-out bundle", () => {
    const md = renderOpenWebUiMemoryNoteMarkdown({
      memories: [],
      notes: [],
      warnings: [MEMORY_NOTE_OPT_IN_WARNING,],
      optIn: false,
    },);

    expect(md,).toContain("opt_in: false",);
    expect(md,).toContain(MEMORY_NOTE_OPT_IN_WARNING,);
    expect(md,).toContain("_No memories imported._",);
  });

  test("extractNoteContentText normalizes string, rich-text and JSON payloads", () => {
    expect(extractNoteContentText("plain text",),).toEqual({ contentText: "plain text", contentFormat: "text", },);
    expect(extractNoteContentText("## Heading",),).toEqual({ contentText: "## Heading", contentFormat: "markdown", },);
    expect(extractNoteContentText("   ",),).toEqual({ contentText: "", contentFormat: "empty", },);
    expect(extractNoteContentText(null,),).toEqual({ contentText: "", contentFormat: "empty", },);
    expect(extractNoteContentText({ text: "from text key", },),).toEqual({
      contentText: "from text key",
      contentFormat: "text",
    },);

    expect(
      extractNoteContentText({ content: { type: "doc", content: [{ type: "text", text: "Hello", },], }, },),
    ).toEqual({ contentText: "Hello", contentFormat: "text", },);

    const json = extractNoteContentText({ content: { foo: "bar", }, },);
    expect(json.contentFormat,).toBe("json",);
    expect(json.contentText,).toContain("foo",);
  });

  test("extractOpenWebUiMemoriesNotes accepts a Database or a snapshot path", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    dbs.push(db,);

    const fromDb = extractOpenWebUiMemoriesNotes(db, { optIn: true, },);
    expect(fromDb.memories,).toHaveLength(7,);
    expect(fromDb.notes,).toHaveLength(5,);

    const fromPath = extractOpenWebUiMemoriesNotes(dbPath, { optIn: true, },);
    expect(fromPath.memories,).toHaveLength(7,);
  });

  test("readOpenWebUiMemoriesNotes snapshots the source root and returns a manifest", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const sourceRoot = path.join(root, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const db = makeFixtureDb(path.join(sourceRoot, "webui.db",),);
    db.close();

    const out = readOpenWebUiMemoriesNotes(sourceRoot, {
      optIn: true,
      tmpDir: path.join(root, "tmp",),
    },);

    try {
      expect(out.memories,).toHaveLength(7,);
      expect(out.manifest.counts.memory,).toBe(7,);
      expect(out.sourceRoot,).toBe(fs.realpathSync(sourceRoot,),);
    } finally {
      out.cleanup();
    }
  });

  test("memoryNoteSupport helpers normalize types and read rows", () => {
    expect(memoryNoteSupport.normalizeMemoryType(" USER ",),).toBe("user",);
    expect(memoryNoteSupport.memoryTags("context",),).toEqual([
      "openwebui",
      "memory",
      "memory_type:context",
      "context",
    ],);

    expect(memoryNoteSupport.normalizeEpoch(1.9,),).toBe(1,);

    const root = makeTmpRoot();
    roots.push(root,);
    const db = makeFixtureDb(path.join(root, "webui.db",),);
    dbs.push(db,);
    expect(memoryNoteSupport.readMemoryRows(db,).length,).toBe(7,);
    expect(memoryNoteSupport.readNoteRows(db,).length,).toBe(5,);
  });
});
