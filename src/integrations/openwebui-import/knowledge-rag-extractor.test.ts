// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  extractOpenWebUiKnowledgeRagFromDb,
  extractOpenWebUiKnowledgeRagFromSnapshot,
  KNOWLEDGE_NO_EMBEDDING_RUN_WARNING,
  KNOWLEDGE_RAG_REBUILD_WARNING,
  KNOWLEDGE_USER_MEMORY_SIGNAL_WARNING,
  KNOWLEDGE_WEB_SEARCH_CACHE_WARNING,
  readOpenWebUiKnowledgeRag,
} from "./knowledge-rag-extractor";

setDefaultTimeout(30_000,);

function makeTmpRoot(prefix = "s7-",): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, prefix,),);
}

function makeBaseDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE knowledge (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      name TEXT,
      description TEXT,
      data TEXT,
      meta TEXT,
      access_control TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE knowledge_file (
      id TEXT PRIMARY KEY,
      knowledge_id TEXT,
      file_id TEXT,
      user_id TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      data TEXT,
      meta TEXT,
      hash TEXT
    );
    CREATE TABLE knowledge_directory (
      id TEXT PRIMARY KEY,
      knowledge_id TEXT,
      parent_id TEXT,
      name TEXT,
      path TEXT,
      user_id TEXT,
      data TEXT,
      meta TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE document (
      id TEXT PRIMARY KEY,
      collection_name TEXT,
      name TEXT,
      title TEXT,
      filename TEXT,
      content TEXT,
      user_id TEXT,
      timestamp INTEGER,
      data TEXT,
      meta TEXT,
      hash TEXT
    );
    CREATE TABLE file (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      filename TEXT,
      meta TEXT,
      created_at INTEGER,
      hash TEXT,
      data TEXT,
      updated_at INTEGER,
      path TEXT
    );
    CREATE TABLE config (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      data TEXT NOT NULL
    );
  `,);

  return db;
}

function makeChromaDb(
  chromaPath: string,
  collections: Array<{
    id: string;
    name: string;
    dimension: number;
    space?: string;
  }>,
): void {
  fs.mkdirSync(path.dirname(chromaPath,), { recursive: true, },);
  const db = new Database(chromaPath,);
  db.exec(`
    CREATE TABLE collections (
      id TEXT PRIMARY KEY,
      name TEXT,
      dimension INTEGER,
      config_json_str TEXT
    );
    CREATE TABLE collection_metadata (
      collection_id TEXT,
      key TEXT,
      string_value TEXT,
      int_value INTEGER,
      float_value REAL
    );
    CREATE TABLE embeddings (
      id INTEGER PRIMARY KEY,
      collection_id TEXT,
      embedding_blob BLOB
    );
    CREATE TABLE segments (
      id TEXT PRIMARY KEY,
      type TEXT,
      scope TEXT,
      collection TEXT
    );
  `,);

  const insertCollection = db.prepare(
    "INSERT INTO collections (id, name, dimension, config_json_str) VALUES (?, ?, ?, ?)",
  );

  const insertMeta = db.prepare(
    "INSERT INTO collection_metadata (collection_id, key, string_value) VALUES (?, ?, ?)",
  );

  const insertEmbedding = db.prepare(
    "INSERT INTO embeddings (collection_id, embedding_blob) VALUES (?, ?)",
  );

  for (const c of collections) {
    insertCollection.run(c.id, c.name, c.dimension, "{}",);
    insertMeta.run(c.id, "hnsw:space", c.space ?? "cosine",);
    // Sentinel embedding blob: if code ever read/imported embeddings, it would be visible.
    insertEmbedding.run(c.id, new Uint8Array([0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0xFF,],),);
  }

  db.close();
}

function makeHnswSegmentDir(vectorDbDir: string, name: string,): string {
  const dir = path.join(vectorDbDir, name,);
  fs.mkdirSync(dir, { recursive: true, },);
  // Binary-looking sentinel files. The extractor must never read them.
  const payload = Buffer.from("HNSW_BINARY_SENTINEL_DO_NOT_READ", "utf8",);
  for (const f of ["data_level0.bin", "header.bin", "length.bin", "link_lists.bin",]) {
    fs.writeFileSync(path.join(dir, f,), payload,);
  }

  return dir;
}

function chmodTree(target: string, mode: number,): void {
  if (!fs.existsSync(target,)) { return; }
  const st = fs.statSync(target,);
  fs.chmodSync(target, mode,);
  if (st.isDirectory()) {
    for (const entry of fs.readdirSync(target,)) {
      chmodTree(path.join(target, entry,), mode,);
    }
  }
}

describe("openwebui knowledge/rag extractor (S7)", () => {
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
      // Restore permissions so cleanup can remove unreadable sentinel files.
      try {
        chmodTree(root, 0o755,);
      } catch {
        // ignore
      }

      fs.rmSync(root, { recursive: true, force: true, },);
    }
  },);

  test("empty knowledge tables produce zero rebuildable items with clean report", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = makeBaseDb(dbPath,);
    dbs.push(db,);

    // No vector_db directory present.
    const out = extractOpenWebUiKnowledgeRagFromDb(db, { sourceRoot: root, homePath: null, },);

    expect(out.knowledge,).toEqual([],);
    expect(out.knowledgeFiles,).toEqual([],);
    expect(out.knowledgeDirectories,).toEqual([],);
    expect(out.documents,).toEqual([],);
    expect(out.fileLinks,).toEqual([],);
    expect(out.rebuildManifest,).toEqual([],);
    expect(out.vectorCollections,).toEqual([],);
    expect(out.vectorDbPresent,).toBe(false,);
    expect(out.vectorMetadataRead,).toBe(false,);
    expect(out.hnswBinaryRead,).toBe(false,);

    expect(out.counts.knowledge_rows,).toBe(0,);
    expect(out.counts.knowledge_file_rows,).toBe(0,);
    expect(out.counts.knowledge_directory_rows,).toBe(0,);
    expect(out.counts.document_rows,).toBe(0,);
    expect(out.counts.file_rows,).toBe(0,);
    expect(out.counts.rebuild_manifest_records,).toBe(0,);
    expect(out.counts.vector_collections,).toBe(0,);

    expect(out.warnings,).toContain(KNOWLEDGE_RAG_REBUILD_WARNING,);
    expect(out.warnings,).toContain(KNOWLEDGE_NO_EMBEDDING_RUN_WARNING,);
    expect(out.warnings.some((w,) => w.includes("knowledge table present but empty",)),).toBe(true,);
    expect(out.warnings.some((w,) => w.includes("knowledge_file table present but empty",)),).toBe(true,);
    expect(out.warnings.some((w,) => w.includes("knowledge_directory table present but empty",)),).toBe(true,);
    expect(out.warnings.some((w,) => w.includes("document table present but empty",)),).toBe(true,);
    expect(out.warnings.some((w,) => w.includes("vector_db/ directory not found",)),).toBe(true,);
  });

  test("vector_db collections classified and marked rebuild-not-import; HNSW binaries never read", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = makeBaseDb(dbPath,);
    dbs.push(db,);

    const vectorDbDir = path.join(root, "vector_db",);
    fs.mkdirSync(vectorDbDir, { recursive: true, },);
    makeChromaDb(path.join(vectorDbDir, "chroma.sqlite3",), [
      { id: "c-web-2", name: "web-search-def456", dimension: 384, space: "cosine", },
      { id: "c-web-1", name: "web-search-abc123", dimension: 384, space: "cosine", },
      { id: "c-mem", name: "user-memory-u1", dimension: 384, space: "cosine", },
      { id: "c-other", name: "kb-custom-notes", dimension: 768, space: "l2", },
    ],);

    // Realistic HNSW segment dirs with binary files. Make them unreadable to prove no reads.
    const segA = makeHnswSegmentDir(vectorDbDir, "seg-web-1",);
    const segB = makeHnswSegmentDir(vectorDbDir, "seg-user-memory",);
    const segC = makeHnswSegmentDir(vectorDbDir, "seg-other",);
    for (const seg of [segA, segB, segC,]) {
      for (const f of fs.readdirSync(seg,)) {
        fs.chmodSync(path.join(seg, f,), 0o000,);
      }
    }

    const out = extractOpenWebUiKnowledgeRagFromDb(db, { sourceRoot: root, homePath: null, },);

    expect(out.vectorDbPresent,).toBe(true,);
    expect(out.vectorMetadataRead,).toBe(true,);
    expect(out.hnswBinaryRead,).toBe(false,);

    // Deterministic name order.
    expect(out.vectorCollections.map((c,) => c.name),).toEqual([
      "kb-custom-notes",
      "user-memory-u1",
      "web-search-abc123",
      "web-search-def456",
    ],);

    const byName = new Map(out.vectorCollections.map((c,) => [c.name, c,] as const),);

    const ws1 = byName.get("web-search-abc123",);
    expect(ws1?.class,).toBe("web_search_cache",);
    expect(ws1?.action,).toBe("skip_cache",);
    expect(ws1?.vectorsImportable,).toBe(false,);
    expect(ws1?.dimension,).toBe(384,);
    expect(ws1?.distanceSpace,).toBe("cosine",);
    expect(ws1?.note.toLowerCase(),).toContain("skip",);

    const ws2 = byName.get("web-search-def456",);
    expect(ws2?.class,).toBe("web_search_cache",);
    expect(ws2?.action,).toBe("skip_cache",);
    expect(ws2?.vectorsImportable,).toBe(false,);

    const mem = byName.get("user-memory-u1",);
    expect(mem?.class,).toBe("user_memory",);
    expect(mem?.action,).toBe("existence_signal_only",);
    expect(mem?.vectorsImportable,).toBe(false,);
    expect(mem?.note.toLowerCase(),).toContain("existence signal",);

    const other = byName.get("kb-custom-notes",);
    expect(other?.class,).toBe("knowledge_or_other",);
    expect(other?.action,).toBe("rebuild_not_import",);
    expect(other?.vectorsImportable,).toBe(false,);
    expect(other?.dimension,).toBe(768,);
    expect(other?.distanceSpace,).toBe("l2",);

    // All marked rebuild-not-import in the sense of no vector import.
    expect(out.vectorCollections.every((c,) => c.vectorsImportable === false),).toBe(true,);

    expect(out.counts.vector_collections,).toBe(4,);
    expect(out.counts.vector_collections_web_search_cache,).toBe(2,);
    expect(out.counts.vector_collections_user_memory_signal,).toBe(1,);
    expect(out.counts.vector_collections_knowledge_or_other,).toBe(1,);

    expect(out.warnings,).toContain(KNOWLEDGE_RAG_REBUILD_WARNING,);
    expect(out.warnings,).toContain(KNOWLEDGE_WEB_SEARCH_CACHE_WARNING,);
    expect(out.warnings,).toContain(KNOWLEDGE_USER_MEMORY_SIGNAL_WARNING,);
    expect(out.warnings.some((w,) => w.includes("HNSW binaries not read/imported",)),).toBe(true,);

    // No embedding blob / HNSW sentinel leaked into output.
    const text = JSON.stringify(out,);
    expect(text,).not.toContain("HNSW_BINARY_SENTINEL_DO_NOT_READ",);
    expect(text,).not.toContain("deadbeef",);
  });

  test("knowledge/file rows emit rebuildable manifest records (no secrets, paths redacted)", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = makeBaseDb(dbPath,);
    dbs.push(db,);

    db.prepare(
      "INSERT INTO knowledge (id,user_id,name,description,data,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      "k1",
      "u1",
      "Docs KB",
      "internal docs",
      JSON.stringify({ file_ids: ["f1",], },),
      JSON.stringify({ source: "/home/alice/docs", },),
      1700000000,
      1700000100,
    );

    db.prepare(
      "INSERT INTO knowledge_file (id,knowledge_id,file_id,user_id,created_at,updated_at,data,meta,hash) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(
      "kf1",
      "k1",
      "f1",
      "u1",
      1700000001,
      1700000101,
      JSON.stringify({
        path: "/home/alice/docs/readme.md",
        content_type: "text/markdown",
        size: 1234,
        secret: "DO-NOT-READ",
      },),
      JSON.stringify({
        title: "Readme",
        source: "/home/alice/docs/readme.md",
        content_type: "text/markdown",
        size: 1234,
      },),
      "sha256:filehash1",
    );

    db.prepare(
      "INSERT INTO document (id,collection_name,name,title,filename,content,user_id,timestamp,meta,hash) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(
      "d1",
      "k1",
      "readme.md",
      "Readme Doc",
      "/home/alice/docs/readme.md",
      "secret document body should not be emitted by manifest shape",
      "u1",
      1700000002,
      JSON.stringify({ content_type: "text/markdown", size: 222, source: "/home/alice/docs/readme.md", },),
      "sha256:dochash1",
    );

    db.prepare(
      "INSERT INTO file (id,user_id,filename,meta,created_at,hash,data,updated_at,path) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(
      "f1",
      "u1",
      "readme.md",
      JSON.stringify({ content_type: "text/markdown", size: 1234, },),
      1700000001,
      "sha256:filehash1",
      "{}",
      1700000101,
      "/home/alice/uploads/readme.md",
    );

    // Secret-bearing config row must not be surfaced by this extractor.
    db.prepare("INSERT INTO config (data) VALUES (?)",).run(
      JSON.stringify({ "openai.api_keys": ["sk-secret",], "web.search.password": "hunter2", },),
    );

    const out = extractOpenWebUiKnowledgeRagFromDb(db, { sourceRoot: root, homePath: "/home/alice", },);

    expect(out.counts.knowledge_rows,).toBe(1,);
    expect(out.counts.knowledge_file_rows,).toBe(1,);
    expect(out.counts.document_rows,).toBe(1,);
    expect(out.counts.file_rows,).toBe(1,);
    expect(out.counts.knowledge_relevant_file_links,).toBe(1,);
    expect(out.rebuildManifest.length,).toBe(4,); // knowledge + knowledge_file + document + linked file

    // Deterministic ordering: kind/table/id.
    const keys = out.rebuildManifest.map((r,) => `${r.kind}:${r.sourceTable}:${r.sourceId}`);
    expect(keys,).toEqual([
      "document:document:d1",
      "file_link:file:f1",
      "knowledge:knowledge:k1",
      "knowledge_file:knowledge_file:kf1",
    ],);

    const knowledge = out.knowledge[0];
    expect(knowledge?.kind,).toBe("knowledge",);
    expect(knowledge?.source,).toBe("openwebui",);
    expect(knowledge?.sourceId,).toBe("k1",);
    expect(knowledge?.title,).toBe("Docs KB",);
    expect(knowledge?.rebuildAction,).toBe("reembed_source",);
    expect(knowledge?.embeddingImported,).toBe(false,);

    const kf = out.knowledgeFiles[0];
    expect(kf?.kind,).toBe("knowledge_file",);
    expect(kf?.sourceId,).toBe("kf1",);
    expect(kf?.linkedIds.knowledge_id,).toBe("k1",);
    expect(kf?.linkedIds.file_id,).toBe("f1",);
    expect(kf?.hash,).toBe("sha256:filehash1",);
    expect(kf?.mimeType,).toBe("text/markdown",);
    expect(kf?.sizeBytes,).toBe(1234,);
    expect(kf?.fileRef,).toBe("~/docs/readme.md",);
    expect(kf?.embeddingImported,).toBe(false,);

    const doc = out.documents[0];
    expect(doc?.kind,).toBe("document",);
    expect(doc?.sourceId,).toBe("d1",);
    expect(doc?.title,).toBe("Readme Doc",);
    expect(doc?.fileRef,).toBe("~/docs/readme.md",);
    expect(doc?.hash,).toBe("sha256:dochash1",);
    expect(doc?.embeddingImported,).toBe(false,);

    const fileLink = out.fileLinks[0];
    expect(fileLink?.kind,).toBe("file_link",);
    expect(fileLink?.sourceId,).toBe("f1",);
    expect(fileLink?.fileRef,).toBe("~/uploads/readme.md",);
    expect(fileLink?.hash,).toBe("sha256:filehash1",);
    expect(fileLink?.mimeType,).toBe("text/markdown",);
    expect(fileLink?.sizeBytes,).toBe(1234,);

    // No embeddings / no HNSW reads.
    expect(out.hnswBinaryRead,).toBe(false,);
    expect(out.warnings,).toContain(KNOWLEDGE_RAG_REBUILD_WARNING,);
    expect(out.warnings,).toContain(KNOWLEDGE_NO_EMBEDDING_RUN_WARNING,);

    // No secrets / no local home path / no raw document content leak.
    const text = JSON.stringify(out,);
    expect(text,).not.toContain("sk-secret",);
    expect(text,).not.toContain("hunter2",);
    expect(text,).not.toContain("openai.api_keys",);
    expect(text,).not.toContain("/home/alice",);
    expect(text,).not.toContain("secret document body should not be emitted",);
    expect(text,).not.toContain("DO-NOT-READ",);
  });

  test("snapshot + readOpenWebUiSource integration reports vector_db without reading binaries", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = makeBaseDb(dbPath,);
    // Make it look like a real OpenWebUI source root for readOpenWebUiSource.
    db.exec("CREATE TABLE chat (id TEXT PRIMARY KEY, chat TEXT);",);
    db.exec("CREATE TABLE chat_message (id TEXT PRIMARY KEY, chat_id TEXT, content TEXT);",);
    db.close(); // readOpenWebUiSource snapshots it

    const vectorDbDir = path.join(root, "vector_db",);
    fs.mkdirSync(vectorDbDir, { recursive: true, },);
    makeChromaDb(path.join(vectorDbDir, "chroma.sqlite3",), [
      { id: "c1", name: "web-search-zzz", dimension: 384, },
      { id: "c2", name: "user-memory-u9", dimension: 384, },
      { id: "c3", name: "custom-kb", dimension: 384, },
    ],);

    const seg = makeHnswSegmentDir(vectorDbDir, "seg-1",);
    for (const f of fs.readdirSync(seg,)) {
      fs.chmodSync(path.join(seg, f,), 0o000,);
    }

    const direct = extractOpenWebUiKnowledgeRagFromSnapshot(dbPath, { sourceRoot: root, homePath: null, },);
    expect(direct.vectorDbPresent,).toBe(true,);

    // Convenience reader should work from source root (creates snapshot itself).
    const out = readOpenWebUiKnowledgeRag(root, { redactHomePath: null, },);
    try {
      expect(out.vectorDbPresent,).toBe(true,);
      expect(out.vectorMetadataRead,).toBe(true,);
      expect(out.hnswBinaryRead,).toBe(false,);
      expect(out.vectorCollections.map((c,) => c.class).sort(),).toEqual([
        "knowledge_or_other",
        "user_memory",
        "web_search_cache",
      ],);

      expect(out.rebuildManifest,).toEqual([],);
      expect(out.manifest.sourceRoot,).toContain(root.split("/",).pop() ?? "",);
    } finally {
      out.cleanup();
    }
  });
});
