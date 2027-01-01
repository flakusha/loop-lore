// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for `src/rag/ingest/ingest.ts` against a real migrated in-memory
 * SQLite DB. The embedding function is a deterministic in-process fake - no
 * network, no module mocking.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import type { DB, } from "../../db";
import { createSqliteDialect, } from "../../db/index";
import { ragCounterSamples, resetRagCounters, } from "../../observability/rag-counters";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { chunkText, } from "./chunk";
import { INGEST_TXN_BATCH, ingestRagDocument, } from "./ingest";
import { reindexRagDocument, } from "./reindex";
import type { EmbedFn, RagDocumentInput, } from "./types";

let fixture: TestDb;
let db: Kysely<DB>;

beforeAll(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

/** Deterministic fake embedding - three dimensions, no network. */
const fakeEmbed: EmbedFn = async (text,) => new Float32Array([text.length, 1, 0.5,],);

/**
 * @param overrides
 */
function doc(overrides: Partial<RagDocumentInput> = {},): RagDocumentInput {
  return {
    sourceKind: "manual",
    sourceId: `src-${crypto.randomUUID()}`,
    text: "Loop lore stores documents as chunks. ".repeat(40,).trim(),
    ...overrides,
  };
}

/**
 * @param documentId
 */
async function chunkIds(documentId: string,): Promise<string[]> {
  const rows = await db
    .selectFrom("rag_chunks",)
    .select("id",)
    .where("document_id", "=", documentId,)
    .orderBy("chunk_index",)
    .execute();

  return rows.map((row,) => row.id);
}

/**
 * @param documentId
 */
function ftsCount(documentId: string,): number {
  const row = fixture.sqlite
    .query("SELECT count(*) AS c FROM rag_chunks_fts WHERE document_id = ?",)
    .get(documentId,) as { c: number };

  return row.c;
}

describe("ingestRagDocument", () => {
  test("stores document metadata, chunks and embeddings", async () => {
    const input = doc({ title: "Manual", scope: { worldId: "world-1", }, },);
    const result = await ingestRagDocument(db, fakeEmbed, input, { model: "fake-model", },);
    const expectedChunks = chunkText(input.text,).length;

    expect(result.status,).toBe("ingested",);
    expect(result.chunks,).toBe(expectedChunks,);
    expect(result.embeddingIds,).toHaveLength(expectedChunks,);

    const row = await db
      .selectFrom("rag_documents",)
      .selectAll()
      .where("id", "=", result.documentId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("ready",);
    expect(row.chunk_count,).toBe(expectedChunks,);
    expect(row.scope_world_id,).toBe("world-1",);
    expect(row.title,).toBe("Manual",);
    expect(row.token_count,).toBeGreaterThan(0,);

    const first = await db
      .selectFrom("rag_chunks",)
      .selectAll()
      .where("document_id", "=", result.documentId,)
      .orderBy("chunk_index",)
      .executeTakeFirstOrThrow();

    expect(first.chunk_index,).toBe(0,);
    expect(first.start_offset,).toBe(0,);
    expect(first.token_estimate,).toBeGreaterThan(0,);

    const embeddings = await db
      .selectFrom("rag_chunk_embeddings",)
      .innerJoin("rag_chunks", "rag_chunks.id", "rag_chunk_embeddings.chunk_id",)
      .select(["rag_chunk_embeddings.model", "rag_chunk_embeddings.dimensions",],)
      .where("rag_chunks.document_id", "=", result.documentId,)
      .execute();

    expect(embeddings,).toHaveLength(expectedChunks,);
    for (const embedding of embeddings) {
      expect(embedding.model,).toBe("fake-model",);
      expect(embedding.dimensions,).toBe(3,);
    }
  });

  test("re-ingesting identical content is a no-op", async () => {
    const input = doc();
    const first = await ingestRagDocument(db, fakeEmbed, input,);
    const before = await chunkIds(first.documentId,);

    const second = await ingestRagDocument(db, fakeEmbed, input,);
    expect(second.status,).toBe("unchanged",);
    expect(second.chunks,).toBe(first.chunks,);
    expect(await chunkIds(first.documentId,),).toEqual(before,);
  });

  test("identical content with a new scope refreshes scope columns only", async () => {
    const base = doc({ scope: { userId: "user-1", }, },);
    const first = await ingestRagDocument(db, fakeEmbed, base,);
    const before = await chunkIds(first.documentId,);

    const second = await ingestRagDocument(db, fakeEmbed, {
      ...base,
      scope: { userId: "user-1", worldId: "world-2", },
    },);

    expect(second.status,).toBe("unchanged",);
    expect(await chunkIds(first.documentId,),).toEqual(before,);

    const row = await db.selectFrom("rag_documents",).select(["scope_user_id", "scope_world_id",],)
      .where("id", "=", first.documentId,).executeTakeFirst();

    expect(row?.scope_user_id,).toBe("user-1",);
    expect(row?.scope_world_id,).toBe("world-2",);
  });

  test("normalises line endings so CRLF and LF are the same content", async () => {
    const sourceId = `src-${crypto.randomUUID()}`;
    const lf = await ingestRagDocument(db, fakeEmbed, doc({ sourceId, text: "line one\nline two", },),);
    const crlf = await ingestRagDocument(db, fakeEmbed, doc({ sourceId, text: "line one\r\nline two", },),);
    expect(crlf.documentId,).toBe(lf.documentId,);
    expect(crlf.status,).toBe("unchanged",);
  });

  test("changed content replaces stale chunks", async () => {
    const sourceId = `src-${crypto.randomUUID()}`;
    const first = await ingestRagDocument(db, fakeEmbed, doc({ sourceId, text: "alpha ".repeat(300,), },),);
    const oldIds = await chunkIds(first.documentId,);

    const second = await ingestRagDocument(db, fakeEmbed, doc({ sourceId, text: "beta ".repeat(120,), },),);
    expect(second.status,).toBe("ingested",);
    expect(second.documentId,).toBe(first.documentId,);

    const newIds = await chunkIds(second.documentId,);
    expect(newIds,).toHaveLength(second.chunks,);
    expect(newIds.some((id,) => oldIds.includes(id,)),).toBe(false,);

    const orphanVectors = await db
      .selectFrom("rag_chunk_embeddings",)
      .select("chunk_id",)
      .where("chunk_id", "in", oldIds,)
      .execute();

    expect(orphanVectors,).toHaveLength(0,);

    const row = await db
      .selectFrom("rag_documents",)
      .select(["chunk_count",],)
      .where("id", "=", second.documentId,)
      .executeTakeFirstOrThrow();

    expect(row.chunk_count,).toBe(second.chunks,);
  });

  test("embedding failure leaves the previous version intact", async () => {
    const sourceId = `src-${crypto.randomUUID()}`;
    const first = await ingestRagDocument(db, fakeEmbed, doc({ sourceId, text: "alpha ".repeat(100,), },),);
    const before = await db
      .selectFrom("rag_documents",)
      .select(["content_hash", "chunk_count",],)
      .where("id", "=", first.documentId,)
      .executeTakeFirstOrThrow();

    const failing: EmbedFn = async () => {
      throw new Error("provider down",);
    };

    const second = await ingestRagDocument(db, failing, doc({ sourceId, text: "beta ".repeat(100,), },),);

    expect(second.status,).toBe("failed",);
    expect(second.reason,).toContain("embedding_failed",);
    const after = await db
      .selectFrom("rag_documents",)
      .select(["content_hash", "chunk_count",],)
      .where("id", "=", first.documentId,)
      .executeTakeFirstOrThrow();

    expect(after.content_hash,).toBe(before.content_hash,);
    expect(after.chunk_count,).toBe(before.chunk_count,);
    expect(await chunkIds(first.documentId,),).toHaveLength(first.chunks,);
  });

  test("deleting a document cascades chunks, embeddings and FTS rows", async () => {
    const result = await ingestRagDocument(db, fakeEmbed, doc({ text: "zephyrquartz token. ".repeat(30,), },),);
    const ids = await chunkIds(result.documentId,);
    expect(ftsCount(result.documentId,),).toBe(ids.length,);

    await db.deleteFrom("rag_documents",).where("id", "=", result.documentId,).execute();

    expect(await chunkIds(result.documentId,),).toHaveLength(0,);
    const vectors = await db
      .selectFrom("rag_chunk_embeddings",)
      .select("chunk_id",)
      .where("chunk_id", "in", ids,)
      .execute();

    expect(vectors,).toHaveLength(0,);
    expect(ftsCount(result.documentId,),).toBe(0,);
  });

  test("chunk content is searchable through FTS", async () => {
    const result = await ingestRagDocument(
      db,
      fakeEmbed,
      doc({ text: "The zephyrquartz chronicles. ".repeat(10,), },),
    );

    const hits = fixture.sqlite
      .query("SELECT chunk_id FROM rag_chunks_fts WHERE rag_chunks_fts MATCH ?",)
      .all("zephyrquartz",) as { chunk_id: string }[];

    expect(hits.length,).toBeGreaterThan(0,);
    for (const hit of hits) { expect(result.embeddingIds,).toContain(hit.chunk_id,); }
  });

  test("rejects empty and whitespace-only input safely", async () => {
    for (const text of ["", "   \n\t  ",]) {
      const result = await ingestRagDocument(db, fakeEmbed, doc({ text, },),);
      expect(result.status,).toBe("failed",);
      expect(result.reason,).toBe("empty_content",);
      expect(result.chunks,).toBe(0,);
      expect(result.embeddingIds,).toHaveLength(0,);
    }
  });

  test("rejects a missing source id", async () => {
    const result = await ingestRagDocument(db, fakeEmbed, doc({ sourceId: "   ", },),);
    expect(result.status,).toBe("failed",);
    expect(result.reason,).toBe("missing_source_id",);
    expect(result.documentId,).toBe("",);
  });

  test("rejects documents over the 2000-chunk budget before embedding or storage", async () => {
    const text = "word ".repeat(450_000,);
    expect(chunkText(text,).length,).toBeGreaterThan(2000,);
    let embedCalls = 0;
    const countingEmbed: EmbedFn = async (value,) => {
      embedCalls++;
      return fakeEmbed(value,);
    };

    const result = await ingestRagDocument(db, countingEmbed, doc({ text, },),);
    expect(result.status,).toBe("failed",);
    expect(result.reason,).toContain("chunk_budget_exceeded",);
    expect(result.reason,).toContain("2000",);
    expect(result.chunks,).toBe(0,);
    expect(embedCalls,).toBe(0,);
    const row = await db.selectFrom("rag_documents",).select("id",).where("id", "=", result.documentId,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  test("honours a maxChunksPerDoc override below and at the produced chunk count", async () => {
    const text = "alpha beta gamma delta epsilon zeta eta theta ".repeat(60,).trim();
    const produced = chunkText(text,).length;
    expect(produced,).toBeGreaterThan(1,);
    const limited = await ingestRagDocument(db, fakeEmbed, doc({ text, },), { maxChunksPerDoc: produced - 1, },);
    expect(limited.status,).toBe("failed",);
    expect(limited.reason,).toContain("chunk_budget_exceeded",);
    expect(limited.reason,).toContain(`${produced - 1}-chunk`,);
    const allowed = await ingestRagDocument(db, fakeEmbed, doc({ text, },), { maxChunksPerDoc: produced, },);
    expect(allowed.status,).toBe("ingested",);
    expect(allowed.chunks,).toBe(produced,);
  });

  test("reindex honours a maxChunksPerDoc override", async () => {
    const ingested = await ingestRagDocument(db, fakeEmbed, doc(), { embeddings: false, },);
    expect(ingested.status,).toBe("ingested",);
    const limited = await reindexRagDocument(db, fakeEmbed, ingested.documentId, { maxChunksPerDoc: 0, },);
    expect(limited.status,).toBe("failed",);
    expect(limited.reason,).toBe("chunk_budget_exceeded",);
    const allowed = await reindexRagDocument(db, fakeEmbed, ingested.documentId,);
    expect(allowed.status,).toBe("ingested",);
  });

  test("batches chunk inserts instead of one statement per chunk", async () => {
    const statements: string[] = [];
    const countingDb = new Kysely<DB>({
      dialect: createSqliteDialect(fixture.sqlite,),
      log: (event,) => {
        if (event.level === "query") { statements.push(event.query.sql,); }
      },
    },);

    try {
      const text = Array.from({ length: 4000, }, (_, i,) => `word${i} lore filler text`,).join(" ",);
      const result = await ingestRagDocument(countingDb, fakeEmbed, doc({ text, },), {
        maxChunkChars: 200,
        overlapChars: 0,
      },);

      expect(result.status,).toBe("ingested",);
      expect(result.chunks,).toBeGreaterThan(INGEST_TXN_BATCH,);

      const chunkInserts = statements.filter((sql,) => sql.toLowerCase().includes('insert into "rag_chunks"',));
      expect(chunkInserts.length,).toBeGreaterThan(0,);
      expect(chunkInserts.length,).toBeLessThanOrEqual(Math.ceil(result.chunks / INGEST_TXN_BATCH,),);
      // Stored rows still match one-per-chunk after batching.
      expect(await chunkIds(result.documentId,),).toHaveLength(result.chunks,);
    } finally {
      // ponytail: no countingDb.destroy() - its dialect closes the shared
      // fixture connection later tests in this file still use.
    }
  });
});

describe("ingest metric counters", () => {
  const counter = (name: string,): number => new Map(ragCounterSamples(),).get(name,) ?? -1;

  test("counts one ingested document and its chunks exactly once", async () => {
    resetRagCounters();
    const result = await ingestRagDocument(db, fakeEmbed, doc(), { model: "fake-model", },);

    expect(result.status,).toBe("ingested",);
    expect(counter("loop_lore_rag_documents_ingested_total",),).toBe(1,);
    expect(counter("loop_lore_rag_chunks_stored_total",),).toBe(result.chunks,);
  });

  test("counts one embed failure and keeps the failed-result contract", async () => {
    resetRagCounters();
    const failing: EmbedFn = () => Promise.reject(new Error("provider unavailable",),);
    const result = await ingestRagDocument(db, failing, doc(), { model: "fake-model", },);

    expect(result.status,).toBe("failed",);
    expect(result.reason,).toStartWith("embedding_failed:",);
    expect(counter("loop_lore_rag_embed_failures_total",),).toBe(1,);
    expect(counter("loop_lore_rag_documents_ingested_total",),).toBe(0,);
  });
});
