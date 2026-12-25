// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  classifyOpenWebUiVectorCollection,
  importOpenWebUiKnowledgeWithExplicitReembed,
  inventoryOpenWebUiVectorDb,
  KNOWLEDGE_REEMBED_NO_PIPELINE_WARNING,
  KNOWLEDGE_REEMBED_OPT_IN_WARNING,
  KNOWLEDGE_REEMBED_SENSITIVE_WARNING,
  KNOWLEDGE_VECTOR_NOT_IMPORTED_WARNING,
  planOpenWebUiKnowledgeReembedFromDb,
  reembedOpenWebUiKnowledge,
  reembedOpenWebUiKnowledgeFromDb,
  reembedOpenWebUiKnowledgeFromSnapshot,
} from "./knowledge-reembed";

setDefaultTimeout(30_000,);

function makeTmpRoot(prefix: string,): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, prefix,),);
}

function makeSourceDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE knowledge (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, description TEXT, data TEXT);
    CREATE TABLE knowledge_file (id TEXT PRIMARY KEY, knowledge_id TEXT, file_id TEXT, user_id TEXT);
    CREATE TABLE file (id TEXT PRIMARY KEY, user_id TEXT, filename TEXT, path TEXT, hash TEXT, data TEXT, meta TEXT);
  `,);

  db.prepare("INSERT INTO knowledge (id, user_id, name, description, data) VALUES (?, ?, ?, ?, ?)",)
    .run("k1", "u1", "Docs", "secret-desc", '{"secret":true}',);

  db.prepare("INSERT INTO knowledge (id, user_id, name, description, data) VALUES (?, ?, ?, ?, ?)",)
    .run("k2", "u1", "Notes", null, null,);

  const insertFile = db.prepare(
    "INSERT INTO file (id, user_id, filename, path, hash, data, meta) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );

  // data/meta must never be read; data is intentionally "secret-ish".
  insertFile.run("f1", "u1", "a.txt", "uploads/a.txt", null, "TOP-SECRET-FILE-DATA", '{"content_type":"text/plain"}',);
  insertFile.run("f2", "u1", "b.md", "uploads/b.md", null, "TOP-SECRET-MD", null,);
  insertFile.run("f3", "u1", "outside.txt", "../escape/outside.txt", null, "NOPE", null,);
  insertFile.run("f4", "u1", "vectors.bin", "uploads/vectors.bin", null, "BINARY", null,);
  insertFile.run("f5", "u1", "missing.txt", "uploads/missing.txt", null, "MISSING", null,);

  const insertLink = db.prepare(
    "INSERT INTO knowledge_file (id, knowledge_id, file_id, user_id) VALUES (?, ?, ?, ?)",
  );

  insertLink.run("kf1", "k1", "f1", "u1",);
  insertLink.run("kf2", "k2", "f2", "u1",);
  insertLink.run("kf3", "k1", "f3", "u1",); // traversal
  insertLink.run("kf4", "k1", "f4", "u1",); // hnsw/binary
  insertLink.run("kf5", "k1", "f5", "u1",); // missing
  return db;
}

function writeSourceFiles(root: string,): void {
  fs.mkdirSync(path.join(root, "uploads",), { recursive: true, },);
  fs.writeFileSync(path.join(root, "uploads", "a.txt",), "alpha knowledge\n", "utf8",);
  fs.writeFileSync(path.join(root, "uploads", "b.md",), "# Beta\n\nbody\n", "utf8",);
  // HNSW-like binary that must never be read as embedding/vector import.
  fs.writeFileSync(path.join(root, "uploads", "vectors.bin",), Buffer.from([0, 1, 2, 3, 4, 5,],),);

  // Outside-root target exists (to prove confinement blocks it).
  const outside = path.join(path.dirname(root,), "escape",);
  fs.mkdirSync(outside, { recursive: true, },);
  fs.writeFileSync(path.join(outside, "outside.txt",), "outside", "utf8",);

  // vector_db collections: names only, never read contents.
  fs.mkdirSync(path.join(root, "vector_db", "web-search-aaa",), { recursive: true, },);
  fs.mkdirSync(path.join(root, "vector_db", "web-search-bbb",), { recursive: true, },);
  fs.mkdirSync(path.join(root, "vector_db", "user-memory-u1",), { recursive: true, },);
  fs.mkdirSync(path.join(root, "vector_db", "knowledge-k1",), { recursive: true, },);
  // Binary segment inside collection must never be read.
  fs.writeFileSync(path.join(root, "vector_db", "knowledge-k1", "data_level0.bin",), Buffer.from([9, 9, 9,],),);
  fs.writeFileSync(path.join(root, "vector_db", "chroma.sqlite3",), "SQLITE FAKE", "utf8",);
}

describe("openwebui knowledge re-embed (S7 part 2)", () => {
  const roots: string[] = [];
  const dbs: Database[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0,)) {
      try {
        db.close();
      } catch { /* ignore */ }
    }

    for (const root of roots.splice(0,)) {
      fs.rmSync(root, { recursive: true, force: true, },);
    }
  },);

  test("classifies vector collections deterministically and never marks them importable", () => {
    expect(classifyOpenWebUiVectorCollection("web-search-abc",),).toEqual({
      kind: "web_search_cache",
      disposition: "rebuild_not_import",
      reason: "Ephemeral web-search cache; skip (not imported, not re-embedded).",
    },);

    expect(classifyOpenWebUiVectorCollection("user-memory-u1",),).toEqual({
      kind: "user_memory",
      disposition: "existence_signal_only",
      reason: "User-memory vector collection may be used only as existence signal, not as data source.",
    },);

    expect(classifyOpenWebUiVectorCollection("knowledge-k1",).disposition,).toBe("rebuild_not_import",);
  });

  test("vector_db inventory reads names only (no HNSW binary reads) and classifies collections", () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);

    const inv = inventoryOpenWebUiVectorDb(root,);
    expect(inv.present,).toBe(true,);
    expect(inv.chromaSqlitePresent,).toBe(true,);
    expect(inv.collectionNames,).toEqual(["knowledge-k1", "user-memory-u1", "web-search-aaa", "web-search-bbb",],);
    expect(inv.collections.map((c,) => [c.name, c.kind, c.disposition,]),).toEqual([
      ["knowledge-k1", "knowledge", "rebuild_not_import",],
      ["user-memory-u1", "user_memory", "existence_signal_only",],
      ["web-search-aaa", "web_search_cache", "rebuild_not_import",],
      ["web-search-bbb", "web_search_cache", "rebuild_not_import",],
    ],);

    expect(inv.warnings,).toContain(KNOWLEDGE_VECTOR_NOT_IMPORTED_WARNING,);
  });

  test("without explicit opt-in returns no-op and does not call ingest", async () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);
    const db = makeSourceDb(path.join(root, "webui.db",),);
    dbs.push(db,);

    let calls = 0;
    const plan = await reembedOpenWebUiKnowledgeFromDb(db, root, {
      optIn: false,
      ingest: async () => {
        calls += 1;
        return { status: "ingested", };
      },
    },);

    expect(calls,).toBe(0,);
    expect(plan.optIn,).toBe(false,);
    expect(plan.ingestAttempted,).toBe(false,);
    expect(plan.rebuildRequired,).toBe(false,);
    expect(plan.records,).toHaveLength(0,);
    expect(plan.warnings,).toContain(KNOWLEDGE_REEMBED_OPT_IN_WARNING,);
    expect(plan.warnings.some((w,) => w.includes("sensitive",)),).toBe(false,);
  });

  test("top-level action without opt-in is a no-op (no snapshot) and does not ingest", async () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);
    // Make DB unreadable/absent would not matter; but use a real db anyway.
    const db = makeSourceDb(path.join(root, "webui.db",),);
    db.close();

    let calls = 0;
    const result = await reembedOpenWebUiKnowledge(root, {
      optIn: false,
      ingest: async () => {
        calls += 1;
        return { status: "ingested", };
      },
    },);

    expect(calls,).toBe(0,);
    expect(result.optIn,).toBe(false,);
    expect(result.records,).toHaveLength(0,);
    expect(result.sourceRoot,).toBeNull();
    expect(result.snapshotPath,).toBeNull();
    expect(result.manifest,).toBeNull();
    expect(result.warnings,).toContain(KNOWLEDGE_REEMBED_OPT_IN_WARNING,);
    result.cleanup();
  });

  test("opt-in without ingest callback returns rebuild_required records (no embedding)", async () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);
    const db = makeSourceDb(path.join(root, "webui.db",),);
    dbs.push(db,);

    const plan = planOpenWebUiKnowledgeReembedFromDb(db, root, { optIn: true, },);

    expect(plan.optIn,).toBe(true,);
    expect(plan.ingestAttempted,).toBe(false,);
    expect(plan.rebuildRequired,).toBe(true,);
    expect(plan.warnings,).toContain(KNOWLEDGE_REEMBED_SENSITIVE_WARNING,);
    expect(plan.warnings,).toContain(KNOWLEDGE_REEMBED_NO_PIPELINE_WARNING,);
    expect(plan.records.map((r,) => r.status),).toEqual(["rebuild_required", "rebuild_required",],);
    expect(plan.counts.rebuildRequired,).toBe(2,);
    expect(plan.counts.ingested,).toBe(0,);
  });

  test("opt-in with injected ingest reads eligible files, hashes them, and calls ingest deterministically", async () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);
    const db = makeSourceDb(path.join(root, "webui.db",),);
    dbs.push(db,);

    const seen: Array<Record<string, unknown>> = [];
    const plan = await reembedOpenWebUiKnowledgeFromDb(db, root, {
      optIn: true,
      ingest: async (record,) => {
        seen.push({
          sourceFileId: record.sourceFileId,
          relativePath: record.relativePath,
          sha256: record.sha256,
          sizeBytes: record.sizeBytes,
          sourceKnowledgeId: record.sourceKnowledgeId,
          filename: record.filename,
        },);

        return { status: "ingested", assetId: `asset-${record.sourceFileId}`, };
      },
    },);

    expect(plan.optIn,).toBe(true,);
    expect(plan.ingestAttempted,).toBe(true,);
    expect(plan.rebuildRequired,).toBe(false,);
    expect(plan.counts.ingested,).toBe(2,);
    expect(plan.counts.failed,).toBe(0,);
    expect(plan.counts.rebuildRequired,).toBe(0,);

    // Only the two real knowledge-linked source files are ingested.
    expect(seen.map((r,) => r.sourceFileId),).toEqual(["f1", "f2",],);
    expect(seen.map((r,) => r.relativePath),).toEqual(["uploads/a.txt", "uploads/b.md",],);
    expect(seen[0]?.sourceKnowledgeId,).toBe("k1",);
    expect(seen[1]?.sourceKnowledgeId,).toBe("k2",);
    expect(typeof seen[0]?.sha256,).toBe("string",);
    expect(String(seen[0]?.sha256,).length,).toBe(64,);

    // Records carry rebuildable metadata.
    expect(plan.records.map((r,) => r.status),).toEqual(["ingested", "ingested",],);
    expect(plan.records[0]?.assetId,).toBe("asset-f1",);
    expect(plan.records[0]?.resolvedPath,).toBe(path.join(root, "uploads", "a.txt",),);
    expect(plan.records[0]?.filename,).toBe("a.txt",);

    // Path traversal / missing / binary were not ingested.
    expect(seen.find((r,) => r.sourceFileId === "f3"),).toBeUndefined();
    expect(seen.find((r,) => r.sourceFileId === "f4"),).toBeUndefined();
    expect(seen.find((r,) => r.sourceFileId === "f5"),).toBeUndefined();
    expect(plan.warnings.some((w,) => w.includes("unsafe source path",)),).toBe(true,);
    expect(plan.warnings.some((w,) => w.includes("HNSW/vector binary is not importable",)),).toBe(true,);
    expect(plan.warnings.some((w,) => w.includes("cannot stat source file",)),).toBe(true,);

    // No secret file.data leaked into warnings/records.
    const serialized = JSON.stringify(plan,);
    expect(serialized.includes("TOP-SECRET-FILE-DATA",),).toBe(false,);
    expect(serialized.includes("TOP-SECRET-MD",),).toBe(false,);
  });

  test("deterministic: same source yields same hashes/record order", () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);
    const db = makeSourceDb(path.join(root, "webui.db",),);
    dbs.push(db,);

    const a = planOpenWebUiKnowledgeReembedFromDb(db, root, { optIn: true, },);
    const b = planOpenWebUiKnowledgeReembedFromDb(db, root, { optIn: true, },);

    expect(a.records.map((r,) => [r.sourceFileId, r.sha256, r.relativePath, r.status,]),).toEqual(
      b.records.map((r,) => [r.sourceFileId, r.sha256, r.relativePath, r.status,]),
    );
  });

  test("preserves all knowledge links for a file while deduping ingest work", async () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);
    const db = makeSourceDb(path.join(root, "webui.db",),);
    dbs.push(db,);
    // Link f1 to a second knowledge row too.
    db.prepare(
      "INSERT INTO knowledge_file (id, knowledge_id, file_id, user_id) VALUES (?, ?, ?, ?)",
    ).run("kf6", "k2", "f1", "u1",);

    const seen: string[] = [];
    const plan = await reembedOpenWebUiKnowledgeFromDb(db, root, {
      optIn: true,
      ingest: async (record,) => {
        seen.push(record.sourceFileId,);
        return { status: "ingested", };
      },
    },);

    // Ingest deduped by file (f1 seen once).
    expect(seen,).toEqual(["f1", "f2",],);
    const f1 = plan.records.find((r,) => r.sourceFileId === "f1");
    expect(f1?.sourceKnowledgeId,).toBe("k1",);
    expect(f1?.sourceKnowledgeName,).toBe("Docs",);
    expect(f1?.linkedKnowledgeIds,).toEqual(["k1", "k2",],);
    expect(f1?.linkedKnowledgeNames,).toEqual(["Docs", "Notes",],);
  });

  test("vector collections remain rebuild-not-import and web-search cache is not an ingest source", async () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);
    const db = makeSourceDb(path.join(root, "webui.db",),);
    dbs.push(db,);

    const plan = await reembedOpenWebUiKnowledgeFromDb(db, root, { optIn: true, },);

    const byName = new Map(plan.vectorDb.collections.map((c,) => [c.name, c,]),);
    expect(byName.get("web-search-aaa",)?.disposition,).toBe("rebuild_not_import",);
    expect(byName.get("web-search-aaa",)?.kind,).toBe("web_search_cache",);
    expect(byName.get("user-memory-u1",)?.disposition,).toBe("existence_signal_only",);
    expect(byName.get("knowledge-k1",)?.disposition,).toBe("rebuild_not_import",);

    // No vector_db files become ingest records.
    expect(plan.records.some((r,) => r.relativePath.includes("vector_db",)),).toBe(false,);
  });

  test("top-level explicit action snapshots source and can ingest via injected callback", async () => {
    const root = makeTmpRoot("s7-",);
    roots.push(root,);
    writeSourceFiles(root,);
    const db = makeSourceDb(path.join(root, "webui.db",),);
    db.close(); // snapshot reads from file

    const ingested: string[] = [];
    const result = await importOpenWebUiKnowledgeWithExplicitReembed(root, {
      optIn: true,
      ingest: async (record,) => {
        ingested.push(record.sourceFileId,);
        return { status: "ingested", assetId: `a-${record.sourceFileId}`, };
      },
    },);

    const snapshotPath = result.snapshotPath;
    if (snapshotPath === null) { throw new Error("expected a snapshot path",); }

    try {
      expect(result.optIn,).toBe(true,);
      expect(result.ingestAttempted,).toBe(true,);
      expect(ingested,).toEqual(["f1", "f2",],);
      expect(result.records.every((r,) => r.status === "ingested"),).toBe(true,);
      expect(result.sourceRoot,).toBe(path.resolve(root,),);
      expect(fs.existsSync(snapshotPath,),).toBe(true,);

      const direct = await reembedOpenWebUiKnowledgeFromSnapshot(snapshotPath, root, { optIn: false, },);
      expect(direct.optIn,).toBe(false,);
      expect(direct.warnings,).toContain(KNOWLEDGE_REEMBED_OPT_IN_WARNING,);
    } finally {
      result.cleanup();
    }

    expect(fs.existsSync(snapshotPath,),).toBe(false,);
  });
});
