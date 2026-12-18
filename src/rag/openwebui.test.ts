// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestDb, } from "../test-utils/create-test-db";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import {
  createOpenWebUiKnowledgeIngestFn,
  type OpenWebUiKnowledgeSourceRecord,
} from "./openwebui";

let fixture: TestDb;
let tempParent: string;
let root: string;

beforeEach(async () => {
  fixture = await createTestDb();
  tempParent = fs.mkdtempSync(path.join(os.tmpdir(), "ll-rag-owui-",),);
  root = path.join(tempParent, "source",);
  fs.mkdirSync(root, { recursive: true, },);
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
  fs.rmSync(tempParent, { recursive: true, force: true, },);
},);

function writeSource(relPath: string, content: string | Buffer,): string {
  const fullPath = path.join(root, relPath,);
  fs.mkdirSync(path.dirname(fullPath,), { recursive: true, },);
  fs.writeFileSync(fullPath, content,);
  return fullPath;
}

function makeRecord(
  relPath: string,
  overrides: Partial<OpenWebUiKnowledgeSourceRecord> = {},
): OpenWebUiKnowledgeSourceRecord {
  return {
    kind: "knowledge_file",
    source: "openwebui",
    sourceFileId: `file-${path.basename(relPath,)}`,
    sourceKnowledgeId: "knowledge-1",
    sourceKnowledgeName: "Knowledge One",
    linkedKnowledgeIds: ["knowledge-1",],
    linkedKnowledgeNames: ["Knowledge One",],
    sourceUserId: "user-1",
    filename: path.basename(relPath,),
    resolvedPath: path.join(root, relPath,),
    relativePath: relPath,
    sizeBytes: 0,
    sha256: "deadbeef",
    status: "ready_for_ingest",
    ...overrides,
  };
}

function fakeEmbed(): { texts: string[]; embed: (text: string,) => Promise<Float32Array> } {
  const texts: string[] = [];
  return {
    texts,
    embed: async (text: string,) => {
      texts.push(text,);
      return new Float32Array([3, 4,],);
    },
  };
}

describe("createOpenWebUiKnowledgeIngestFn", () => {
  test("ingests a knowledge source file and maps metadata idempotently", async () => {
    writeSource("docs/guide.md", "Alpha knowledge body.\nBeta knowledge body.",);
    const fake = fakeEmbed();
    const ingest = createOpenWebUiKnowledgeIngestFn({
      db: fixture.db,
      sourceRoot: fs.realpathSync(root,),
      embed: fake.embed,
      model: "fake-model",
      maxChunkChars: 50,
      overlapChars: 0,
    },);

    const first = await ingest(makeRecord("docs/guide.md",),);

    expect(first.status,).toBe("ingested",);
    expect(first.chunks,).toBeGreaterThan(0,);
    expect(first.embeddingIds,).toHaveLength(first.chunks!,);
    expect(fake.texts,).toHaveLength(first.chunks!,);

    const docs = await fixture.db.selectFrom("rag_documents",).selectAll().execute();
    expect(docs,).toHaveLength(1,);
    expect(docs[0]!.source_kind,).toBe("openwebui_knowledge",);
    expect(docs[0]!.source_id,).toBe("file-guide.md",);
    expect(docs[0]!.title,).toBe("Knowledge One",);
    expect(docs[0]!.source_uri,).toBe("docs/guide.md",);
    const meta = JSON.parse(docs[0]!.meta_json,) as Record<string, unknown>;
    expect(meta.knowledgeId,).toBe("knowledge-1",);
    expect(meta.knowledgeIds,).toEqual(["knowledge-1",],);
    expect(meta.sourceTable,).toBe("knowledge_file",);
    expect(meta.contentHash,).toMatch(/^[0-9a-f]{64}$/,);
    expect(meta.relativePath,).toBe("docs/guide.md",);
    expect(meta.sourceHash,).toBe("deadbeef",);
    expect(docs[0]!.meta_json.includes(tempParent,),).toBe(false,);

    const chunksBefore = await fixture.db.selectFrom("rag_chunks",).select("id",).execute();
    const embeddingsBefore = await fixture.db.selectFrom("rag_chunk_embeddings",).select("chunk_id",).execute();
    const embedCalls = fake.texts.length;

    const second = await ingest(makeRecord("docs/guide.md",),);
    expect(second.status,).toBe("ingested",);
    expect(second.chunks,).toBe(first.chunks,);
    // Dev ingest contract: an unchanged re-ingest writes nothing and returns no embedding ids.
    expect(second.embeddingIds,).toEqual([],);
    expect(fake.texts,).toHaveLength(embedCalls,);

    const docsAfter = await fixture.db.selectFrom("rag_documents",).selectAll().execute();
    expect(docsAfter,).toHaveLength(1,);
    const chunksAfter = await fixture.db.selectFrom("rag_chunks",).select("id",).execute();
    expect(chunksAfter,).toHaveLength(chunksBefore.length,);
    const embeddingsAfter = await fixture.db.selectFrom("rag_chunk_embeddings",).select("chunk_id",).execute();
    expect(embeddingsAfter,).toHaveLength(embeddingsBefore.length,);
  });

  test("returns a failed reason for a missing file or missing source root", async () => {
    const fake = fakeEmbed();
    const ingest = createOpenWebUiKnowledgeIngestFn({
      db: fixture.db,
      sourceRoot: fs.realpathSync(root,),
      embed: fake.embed,
    },);

    const result = await ingest(makeRecord("docs/missing.md",),);
    expect(result.status,).toBe("failed",);
    expect(result.reason,).toBe("file_not_found",);

    const invalidRootIngest = createOpenWebUiKnowledgeIngestFn({
      db: fixture.db,
      sourceRoot: path.join(tempParent, "does-not-exist",),
      embed: fake.embed,
    },);

    const invalidRoot = await invalidRootIngest(makeRecord("docs/missing.md",),);
    expect(invalidRoot.status,).toBe("failed",);
    expect(invalidRoot.reason,).toBe("source_root_unavailable",);

    expect(fake.texts,).toHaveLength(0,);
    const docs = await fixture.db.selectFrom("rag_documents",).selectAll().execute();
    expect(docs,).toHaveLength(0,);
  });

  test("blocks traversal and symlink escapes from the source root", async () => {
    const outsidePath = path.join(tempParent, "outside.txt",);
    fs.writeFileSync(outsidePath, "outside secret content",);
    fs.mkdirSync(path.join(root, "docs",), { recursive: true, },);
    const symlinkPath = path.join(root, "docs", "link.md",);
    fs.symlinkSync(outsidePath, symlinkPath,);

    const fake = fakeEmbed();
    const ingest = createOpenWebUiKnowledgeIngestFn({
      db: fixture.db,
      sourceRoot: fs.realpathSync(root,),
      embed: fake.embed,
    },);

    const traversal = await ingest(makeRecord("../outside.txt", {
      resolvedPath: path.join(root, "..", "outside.txt",),
    },),);

    expect(traversal.status,).toBe("skipped",);
    expect(traversal.reason,).toBe("path_outside_source_root",);

    const absoluteEscape = await ingest(makeRecord("outside.txt", { resolvedPath: outsidePath, },),);
    expect(absoluteEscape.status,).toBe("skipped",);
    expect(absoluteEscape.reason,).toBe("path_outside_source_root",);

    const symlinkEscape = await ingest(makeRecord("docs/link.md",),);
    expect(symlinkEscape.status,).toBe("skipped",);
    expect(symlinkEscape.reason,).toBe("path_outside_source_root",);

    expect(fake.texts,).toHaveLength(0,);
    const docs = await fixture.db.selectFrom("rag_documents",).selectAll().execute();
    expect(docs,).toHaveLength(0,);
  });

  test("skips non-text, binary, mislabeled, and oversized files", async () => {
    writeSource("docs/image.png", Buffer.from([0x89, 0x50, 0x4e, 0x47,],),);
    writeSource("docs/binary.txt", Buffer.from([0x61, 0x00, 0x62,],),);
    writeSource("docs/badutf8.txt", Buffer.from([0xff, 0xfe, 0xfd,],),);
    writeSource("docs/note.pdf", "pdf-ish text content",);
    writeSource("docs/mislabel.txt", "looks like text but mime says png",);
    writeSource("docs/big.md", "x".repeat(200,),);

    const fake = fakeEmbed();
    const ingest = createOpenWebUiKnowledgeIngestFn({
      db: fixture.db,
      sourceRoot: fs.realpathSync(root,),
      embed: fake.embed,
      maxBytes: 64,
    },);

    const png = await ingest(makeRecord("docs/image.png",),);
    expect(png.status,).toBe("skipped",);
    expect(png.reason,).toBe("unsupported_file_type",);

    const pdf = await ingest(makeRecord("docs/note.pdf",),);
    expect(pdf.status,).toBe("skipped",);
    expect(pdf.reason,).toBe("unsupported_file_type",);

    const mislabel = await ingest(makeRecord("docs/mislabel.txt", { mimeType: "image/png", },),);
    expect(mislabel.status,).toBe("skipped",);
    expect(mislabel.reason,).toBe("unsupported_file_type",);

    const binary = await ingest(makeRecord("docs/binary.txt",),);
    expect(binary.status,).toBe("skipped",);
    expect(binary.reason,).toBe("binary_content",);

    const badUtf8 = await ingest(makeRecord("docs/badutf8.txt",),);
    expect(badUtf8.status,).toBe("skipped",);
    expect(badUtf8.reason,).toBe("binary_content",);

    const oversized = await ingest(makeRecord("docs/big.md",),);
    expect(oversized.status,).toBe("skipped",);
    expect(oversized.reason,).toBe("file_too_large",);

    expect(fake.texts,).toHaveLength(0,);
    const docs = await fixture.db.selectFrom("rag_documents",).selectAll().execute();
    expect(docs,).toHaveLength(0,);
  });

  test("never reads vector_db files and keeps processing after bad records", async () => {
    const vectorDbPath = writeSource("vector_db/collection/data.bin", "VECTOR-HNSW-CANARY",);
    const chromaPath = writeSource("vector_db/chroma.sqlite3", "CHROMA-CANARY",);
    fs.chmodSync(vectorDbPath, 0o000,);
    fs.chmodSync(chromaPath, 0o000,);
    writeSource("docs/good.md", "good knowledge text for ingest",);

    const fake = fakeEmbed();
    const ingest = createOpenWebUiKnowledgeIngestFn({
      db: fixture.db,
      sourceRoot: fs.realpathSync(root,),
      embed: fake.embed,
      model: "fake-model",
    },);

    const vectorRecord = await ingest(makeRecord("vector_db/collection/data.bin",),);
    expect(vectorRecord.status,).toBe("skipped",);
    expect(vectorRecord.reason,).toBe("unsupported_file_type",);

    const missing = await ingest(makeRecord("docs/missing.md",),);
    expect(missing.status,).toBe("failed",);

    const good = await ingest(makeRecord("docs/good.md",),);
    expect(good.status,).toBe("ingested",);
    expect(good.chunks,).toBeGreaterThan(0,);
    expect(fake.texts.join(" ",),).toContain("good knowledge text",);
    expect(fake.texts.join(" ",),).not.toContain("CANARY",);

    const docs = await fixture.db.selectFrom("rag_documents",).selectAll().execute();
    expect(docs,).toHaveLength(1,);
    expect(docs[0]!.source_id,).toBe("file-good.md",);
    const chunks = await fixture.db.selectFrom("rag_chunks",).selectAll().execute();
    expect(chunks.every((chunk,) => chunk.content.includes("good knowledge text",)),).toBe(true,);
  });
});
