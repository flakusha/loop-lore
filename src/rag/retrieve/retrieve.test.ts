// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { ragRetrieveLatency, ragRetrieveResultSamples, resetRagCounters, } from "../../observability/rag-counters";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { ingestRagDocument, } from "../ingest/ingest";
import type { EmbedFn, RagScope, } from "../ingest/types";
import { createRagService, } from "../service";
import { retrieveRagContext, } from "./retrieve";
import { normalizeRetrieveScope, } from "./types";
import { scanVectorCandidates, } from "./vector";

const MODEL = "fake-embed";
const SCOPE = { userId: "user-1", };

let fixture: TestDb;

beforeEach(async () => {
  fixture = await createTestDb();
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

const embedQuery: EmbedFn = async () => new Float32Array([1, 0,],);

interface DocSpec {
  sourceId: string;
  text: string;
  vector: number[];
  scope?: RagScope;
  model?: string;
  title?: string;
}

async function ingestDoc(spec: DocSpec,): Promise<{ documentId: string; chunkId: string }> {
  const result = await ingestRagDocument(fixture.db, async () => new Float32Array(spec.vector,), {
    sourceKind: "manual",
    sourceId: spec.sourceId,
    title: spec.title ?? spec.sourceId,
    text: spec.text,
    scope: spec.scope ?? SCOPE,
  }, {
    model: spec.model ?? MODEL,
    maxChunkChars: 10_000,
    overlapChars: 0,
  },);

  expect(result.status,).toBe("ingested",);
  return { documentId: result.documentId, chunkId: result.embeddingIds[0]!, };
}

describe("retrieveRagContext", () => {
  test("fuses lexical and vector candidates deterministically", async () => {
    const a = await ingestDoc({ sourceId: "doc-a", text: "alpha shared", vector: [1, 0,], title: "Doc A", },);
    const b = await ingestDoc({ sourceId: "doc-b", text: "alpha shared", vector: [0.6, 0.8,], title: "Doc B", },);

    const first = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
    },);

    const second = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
    },);

    expect(first.map((chunk,) => chunk.chunkId),).toEqual([a.chunkId, b.chunkId,],);
    expect(first.map((chunk,) => chunk.score),).toEqual(second.map((chunk,) => chunk.score),);
    expect(first[0]!.score,).toBeGreaterThan(first[1]!.score,);
    expect(first[0]!.title,).toBe("Doc A",);
    expect(first[0]!.sourceKind,).toBe("manual",);
    expect(first[0]!.sourceId,).toBe("doc-a",);
    expect(first[0]!.chunkIndex,).toBe(0,);
    expect(first[0]!.cosineScore,).toBe(1,);
  });

  test("breaks score ties by chunk id", async () => {
    const a = await ingestDoc({ sourceId: "tie-a", text: "alpha same", vector: [1, 0,], },);
    const b = await ingestDoc({ sourceId: "tie-b", text: "alpha same", vector: [1, 0,], },);
    const expected = [a.chunkId, b.chunkId,].sort();

    const chunks = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
    },);

    expect(chunks.map((chunk,) => chunk.chunkId),).toEqual(expected,);
  });

  test("isolates documents by scope and visibility", async () => {
    const mine = await ingestDoc({
      sourceId: "scope-mine",
      text: "shared alpha",
      vector: [1, 0,],
      scope: { userId: "user-1", },
    },);

    const other = await ingestDoc({
      sourceId: "scope-other",
      text: "shared alpha",
      vector: [1, 0,],
      scope: { userId: "user-2", },
    },);

    const mineOnly = await retrieveRagContext(fixture.db, "alpha", {
      scope: { userId: "user-1", },
      model: MODEL,
      embed: embedQuery,
    },);

    expect(mineOnly.map((chunk,) => chunk.documentId),).toEqual([mine.documentId,],);

    const otherOnly = await retrieveRagContext(fixture.db, "alpha", {
      scope: { userId: "user-2", },
      model: MODEL,
      embed: embedQuery,
    },);

    expect(otherOnly.map((chunk,) => chunk.documentId),).toEqual([other.documentId,],);

    await fixture.db
      .updateTable("rag_documents",)
      .set({ visibility: "shared", },)
      .where("id", "=", other.documentId,)
      .execute();

    const stillPrivate = await retrieveRagContext(fixture.db, "alpha", {
      scope: { userId: "user-1", },
      model: MODEL,
      embed: embedQuery,
    },);

    expect(stillPrivate.map((chunk,) => chunk.documentId),).toEqual([mine.documentId,],);

    const sharedVisible = await retrieveRagContext(fixture.db, "alpha", {
      scope: { userId: "user-2", visibility: "shared", },
      model: MODEL,
      embed: embedQuery,
    },);

    expect(sharedVisible.map((chunk,) => chunk.documentId),).toEqual([other.documentId,],);

    expect(
      await retrieveRagContext(fixture.db, "alpha", { model: MODEL, embed: embedQuery, },),
    ).toEqual([],);
  });

  test("NULL-tolerant scope: world docs surface in prompts, public docs cross users, other chat docs stay hidden", async () => {
    const worldDoc = await ingestDoc({
      sourceId: "f2-world",
      text: "alpha world",
      vector: [1, 0,],
      scope: { worldId: "world-1", },
    },);

    const otherChatDoc = await ingestDoc({
      sourceId: "f2-other-chat",
      text: "alpha theirs",
      vector: [1, 0,],
      scope: { userId: "user-2", worldId: "world-1", chatId: "chat-2", },
    },);

    const publicDoc = await ingestDoc({
      sourceId: "f2-public",
      text: "alpha public",
      vector: [1, 0,],
      scope: { userId: "user-2", worldId: "world-1", },
    },);

    await fixture.db.updateTable("rag_documents",).set({ visibility: "public", },).where(
      "id",
      "=",
      publicDoc.documentId,
    ).execute();

    const promptScope = { userId: "user-1", worldId: "world-1", chatId: "chat-1", };
    const hits = await retrieveRagContext(fixture.db, "alpha", {
      scope: promptScope,
      model: MODEL,
      embed: embedQuery,
    },);

    const ids = hits.map((chunk,) => chunk.documentId);
    expect(ids,).toContain(worldDoc.documentId,);
    expect(ids,).toContain(publicDoc.documentId,);
    expect(ids,).not.toContain(otherChatDoc.documentId,);

    const otherWorld = await retrieveRagContext(fixture.db, "alpha", {
      scope: { ...promptScope, worldId: "world-2", },
      model: MODEL,
      embed: embedQuery,
    },);

    expect(otherWorld.map((chunk,) => chunk.documentId),).not.toContain(publicDoc.documentId,);
  });

  test("R2-1: same-chat doc from another user is participant-shared, other user-only docs stay hidden", async () => {
    const chatDoc = await ingestDoc({
      sourceId: "f2-chat-shared",
      text: "alpha shared",
      vector: [1, 0,],
      scope: { userId: "user-2", worldId: "world-1", chatId: "chat-1", },
    },);

    const foreignUserDoc = await ingestDoc({
      sourceId: "f2-foreign-user",
      text: "alpha foreign",
      vector: [1, 0,],
      scope: { userId: "user-2", worldId: "world-1", },
    },);

    const hits = await retrieveRagContext(fixture.db, "alpha", {
      scope: { userId: "user-1", worldId: "world-1", chatId: "chat-1", },
      model: MODEL,
      embed: embedQuery,
    },);

    const ids = hits.map((chunk,) => chunk.documentId);
    expect(ids,).toContain(chatDoc.documentId,);
    expect(ids,).not.toContain(foreignUserDoc.documentId,);
  });

  test("honours topK", async () => {
    await ingestDoc({ sourceId: "top-1", text: "alpha one", vector: [1, 0,], },);
    await ingestDoc({ sourceId: "top-2", text: "alpha two", vector: [0.8, 0.6,], },);
    await ingestDoc({ sourceId: "top-3", text: "alpha three", vector: [0.6, 0.8,], },);

    const topTwo = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
      topK: 2,
    },);

    expect(topTwo,).toHaveLength(2,);
  });

  test("packs results into the token budget", async () => {
    await ingestDoc({
      sourceId: "budget-big",
      text: `alpha ${"lorem ipsum ".repeat(100,)}`,
      vector: [1, 0,],
    },);

    const small = await ingestDoc({ sourceId: "budget-small", text: "alpha tiny", vector: [0.6, 0.8,], },);

    const packed = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
      maxTokens: 20,
    },);

    expect(packed.map((chunk,) => chunk.chunkId),).toEqual([small.chunkId,],);
  });

  test("reserves the first-ranked chunk per source before filling by rank", async () => {
    const many = await ingestRagDocument(fixture.db, async () => new Float32Array([1, 0,],), {
      sourceKind: "manual",
      sourceId: "many-chunks",
      title: "Many",
      text: "alpha one\nalpha two\nalpha three",
      scope: SCOPE,
    }, {
      model: MODEL,
      maxChunkChars: 12,
      overlapChars: 0,
    },);

    expect(many.status,).toBe("ingested",);
    expect(many.chunks,).toBe(3,);

    const other = await ingestDoc({ sourceId: "other-doc", text: "alpha other", vector: [0.6, 0.8,], },);

    const chunks = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
      topK: 2,
    },);

    expect(chunks,).toHaveLength(2,);
    expect(chunks.map((chunk,) => chunk.documentId).sort(),).toEqual([many.documentId, other.documentId,].sort(),);

    const capped = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
      topK: 3,
      maxPerSource: 1,
    },);

    expect(capped,).toHaveLength(2,);
    expect(new Set(capped.map((chunk,) => chunk.documentId),).size,).toBe(2,);
  });

  test("honours minScore", async () => {
    await ingestDoc({ sourceId: "floor-1", text: "beta content", vector: [0.6, 0.8,], },);

    const kept = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
    },);

    expect(kept,).toHaveLength(1,);

    const filtered = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
      minScore: 0.8,
    },);

    expect(filtered,).toEqual([],);
  });

  test("returns [] for empty queries and no hits", async () => {
    await ingestDoc({ sourceId: "unrelated", text: "beta content", vector: [0, 1,], },);

    expect(await retrieveRagContext(fixture.db, "", { scope: SCOPE, model: MODEL, embed: embedQuery, },),).toEqual([],);
    expect(await retrieveRagContext(fixture.db, "   ", { scope: SCOPE, model: MODEL, embed: embedQuery, },),).toEqual(
      [],
    );

    expect(await retrieveRagContext(fixture.db, "alpha", { scope: SCOPE, model: MODEL, embed: embedQuery, },),).toEqual(
      [],
    );
  });

  test("treats FTS operators and quotes as plain terms", async () => {
    const doc = await ingestDoc({ sourceId: "fts-special", text: "alpha beta", vector: [0, 1,], },);

    const quoted = await retrieveRagContext(fixture.db, `alpha" OR NEAR( * - :`, {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
    },);

    expect(quoted.map((chunk,) => chunk.chunkId),).toEqual([doc.chunkId,],);

    const injected = await retrieveRagContext(fixture.db, `alpha") ; DROP TABLE rag_chunks; --`, {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
    },);

    expect(injected.map((chunk,) => chunk.chunkId),).toEqual([doc.chunkId,],);
    expect(await fixture.db.selectFrom("rag_chunks",).selectAll().execute(),).toHaveLength(1,);

    expect(
      await retrieveRagContext(fixture.db, `"*():`, { scope: SCOPE, model: MODEL, embed: embedQuery, },),
    ).toEqual([],);
  });

  test("filters vector candidates by embedding model", async () => {
    await ingestDoc({ sourceId: "model-a", text: "beta content", vector: [1, 0,], model: "model-a", },);

    const matching = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: "model-a",
      embed: embedQuery,
    },);

    expect(matching,).toHaveLength(1,);

    const mismatched = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: "model-b",
      embed: embedQuery,
    },);

    expect(mismatched,).toEqual([],);
  });

  test("only calls the rerank hook when requested", async () => {
    const a = await ingestDoc({ sourceId: "rerank-a", text: "alpha one", vector: [1, 0,], },);
    const b = await ingestDoc({ sourceId: "rerank-b", text: "alpha two", vector: [0.6, 0.8,], },);

    let calls = 0;
    const rerankFn = async (
      _query: string,
      documents: string[],
      _options: { topN: number },
    ) => {
      calls += 1;
      expect(documents,).toHaveLength(2,);
      return [{ index: 1, score: 0.99, }, { index: 0, score: 0.01, },];
    };

    const off = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
      rerank: false,
      rerankFn,
    },);

    expect(calls,).toBe(0,);
    expect(off.map((chunk,) => chunk.chunkId),).toEqual([a.chunkId, b.chunkId,],);

    const on = await retrieveRagContext(fixture.db, "alpha", {
      scope: SCOPE,
      model: MODEL,
      embed: embedQuery,
      rerank: true,
      rerankFn,
    },);

    expect(calls,).toBe(1,);
    expect(on.map((chunk,) => chunk.chunkId),).toEqual([b.chunkId, a.chunkId,],);
    expect(on[0]!.score,).toBe(0.99,);
    expect(on[0]!.cosineScore,).toBeCloseTo(0.6, 5,);
  });

  test("createRagService applies default hooks and exposes ingest", async () => {
    const service = createRagService({ db: fixture.db, embed: embedQuery, model: MODEL, },);
    const result = await service.ingest(
      { sourceKind: "manual", sourceId: "svc-1", text: "alpha service", scope: SCOPE, },
      {
        maxChunkChars: 100,
        overlapChars: 0,
      },
    );

    expect(result.status,).toBe("ingested",);

    const chunks = await service.retrieve("alpha", { scope: SCOPE, },);
    expect(chunks,).toHaveLength(1,);
    expect(chunks[0]!.sourceId,).toBe("svc-1",);
  });

  test("bounds the vector scan window via maxScanRows", async () => {
    const scope = normalizeRetrieveScope(SCOPE,);
    expect(scope,).not.toBeNull();
    const chunkIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const { chunkId, } = await ingestDoc({
        sourceId: `bound-${i}`,
        text: `bound doc ${i} lore`,
        vector: [1, i / 10,],
      },);

      chunkIds.push(chunkId,);
    }

    const bounded = await scanVectorCandidates(fixture.db, scope!, new Float32Array([1, 0,],), {
      model: MODEL,
      limit: 10,
      maxScanRows: 2,
      batchSize: 1,
    },);

    expect(bounded.length,).toBeLessThanOrEqual(2,);

    const unbounded = await scanVectorCandidates(fixture.db, scope!, new Float32Array([1, 0,],), {
      model: MODEL,
      limit: 10,
    },);

    expect(unbounded.map((candidate,) => candidate.chunkId).sort(),).toEqual([...chunkIds,].sort(),);
  });
});

describe("retrieve metric counters", () => {
  test("counts each direct retrieval once as hit or no-hit", async () => {
    resetRagCounters();
    await ingestDoc({ sourceId: "counted", text: "tide bell", vector: [1, 0,], },);

    await retrieveRagContext(fixture.db, "tide bell", { scope: SCOPE, model: MODEL, embed: embedQuery, },);
    await retrieveRagContext(fixture.db, "tide bell", {
      scope: { userId: "user-2", },
      model: MODEL,
      embed: embedQuery,
    },);

    const results = new Map(ragRetrieveResultSamples(),);
    const latency = ragRetrieveLatency();
    expect(results.get("hit",),).toBe(1,);
    expect(results.get("no_hit",),).toBe(1,);
    expect(latency.count,).toBe(2,);
    expect(latency.buckets.at(-1,),).toEqual(["+Inf", 2,],);
  });
});
