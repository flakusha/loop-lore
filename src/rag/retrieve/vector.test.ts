// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { ingestRagDocument, } from "../ingest/ingest";
import { normalizeRetrieveScope, } from "./types";
import { decodeEmbeddingBlob, normalizeVector, scanVectorCandidates, } from "./vector";

describe("decodeEmbeddingBlob", () => {
  test("round-trips a Float32 blob", () => {
    const blob = new Uint8Array(new Float32Array([1.5, -2.25, 0,],).buffer,);
    const decoded = decodeEmbeddingBlob(blob,);
    expect(Array.from(decoded,),).toEqual([1.5, -2.25, 0,],);
  });

  test("truncates to the requested dimensions when present", () => {
    const blob = new Uint8Array(new Float32Array([1, 2, 3,],).buffer,);
    expect(Array.from(decodeEmbeddingBlob(blob, 2,),),).toEqual([1, 2,],);
    expect(decodeEmbeddingBlob(blob, 99,).length,).toBe(3,);
  });
});

describe("normalizeVector", () => {
  test("unit-normalizes a vector", () => {
    const out = normalizeVector(new Float32Array([3, 4,],),);
    expect(out[0],).toBeCloseTo(0.6,);
    expect(out[1],).toBeCloseTo(0.8,);
  });

  test("returns an empty vector for zero magnitude", () => {
    expect(normalizeVector(new Float32Array([0, 0,],),).length,).toBe(0,);
  });

  test("returns an already-unit vector unchanged", () => {
    const unit = new Float32Array([1, 0,],);
    expect(normalizeVector(unit,),).toBe(unit,);
  });
});

describe("scanVectorCandidates", () => {
  const scope = normalizeRetrieveScope({ userId: "scan-user", },)!;
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  async function ingest(sourceId: string, vector: number[], model = "test-embed",): Promise<string> {
    const result = await ingestRagDocument(
      fixture.db,
      async () => new Float32Array(vector,),
      {
        sourceKind: "manual",
        sourceId,
        title: sourceId,
        text: `scan doc ${sourceId}`,
        scope: { userId: "scan-user", },
      },
      { model, maxChunkChars: 10_000, overlapChars: 0, },
    );

    expect(result.status,).toBe("ingested",);
    return result.embeddingIds[0]!;
  }

  test("honors minScore/limit and chunk-id tie break across models", async () => {
    const rowA = await ingest("tie-a", [1, 0,],);
    const rowB = await ingest("tie-b", [1, 0,],);
    const mid = await ingest("mid", [0.6, 0.8,],);
    await ingest("other-model", [1, 0,], "other-embed",);

    const all = await scanVectorCandidates(fixture.db, scope, new Float32Array([1, 0,],), {
      model: "test-embed",
      limit: 10,
    },);

    expect(all.map((candidate,) => candidate.chunkId),).toEqual(
      [rowA, rowB,].sort().concat(mid,),
    );

    expect(all[2]!.score,).toBeCloseTo(0.6, 5,);

    const capped = await scanVectorCandidates(fixture.db, scope, new Float32Array([1, 0,],), {
      model: "test-embed",
      limit: 2,
    },);

    expect(capped.map((candidate,) => candidate.chunkId),).toEqual([rowA, rowB,].sort(),);

    const floored = await scanVectorCandidates(fixture.db, scope, new Float32Array([1, 0,],), {
      model: "test-embed",
      minScore: 0.7,
    },);

    expect(floored.map((candidate,) => candidate.chunkId),).toEqual([rowA, rowB,].sort(),);
  });

  test("paging preserves top-limit ordering and scores", async () => {
    for (let i = 0; i < 5; i++) {
      await ingest(`page-${i}`, [1, i * 0.1,],);
    }

    const query = new Float32Array([1, 0,],);
    const single = await scanVectorCandidates(fixture.db, scope, query, {
      model: "test-embed",
      limit: 3,
    },);

    const paged = await scanVectorCandidates(fixture.db, scope, query, {
      model: "test-embed",
      limit: 3,
      batchSize: 2,
    },);

    expect(paged.map((candidate,) => candidate.chunkId),).toEqual(single.map((candidate,) => candidate.chunkId),);
    expect(paged.map((candidate,) => candidate.score),).toEqual(single.map((candidate,) => candidate.score),);
  });
});
