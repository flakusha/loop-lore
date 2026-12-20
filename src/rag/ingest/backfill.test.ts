// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for the F3 reindex/backfill lifecycle against a real migrated
 * in-memory SQLite DB. Embeddings use a deterministic in-process fake.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { backfillRagEmbeddings, selectStaleRagDocuments, } from "./backfill";
import { ingestRagDocument, } from "./ingest";
import { reindexRagDocument, } from "./reindex";
import type { EmbedFn, } from "./types";

let fixture: TestDb;
let db: Kysely<DB>;

beforeAll(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

const CURRENT = "current-model";
const STALE = "old-model";
const fakeEmbed: EmbedFn = async () => new Float32Array([1, 0, 0,],);

async function seedDoc(sourceId: string, text: string, model: string, embeddings = true,): Promise<string> {
  const result = await ingestRagDocument(db, fakeEmbed, {
    sourceKind: "manual",
    sourceId,
    text,
  }, { model, embeddings, },);

  expect(result.status,).toBe("ingested",);
  return result.documentId;
}

async function embeddingModels(documentId: string,): Promise<string[]> {
  const rows = await db
    .selectFrom("rag_chunk_embeddings as e",)
    .innerJoin("rag_chunks as c", "c.id", "e.chunk_id",)
    .select("e.model as model",)
    .where("c.document_id", "=", documentId,)
    .execute();

  return rows.map((r,) => r.model);
}

async function docStatus(documentId: string,): Promise<string | undefined> {
  const row = await db
    .selectFrom("rag_documents",)
    .select("status",)
    .where("id", "=", documentId,)
    .executeTakeFirst();

  return row?.status;
}

describe("rag embedding backfill (F3/B9)", () => {
  test("selects and re-embeds only stale-model documents", async () => {
    const staleId = await seedDoc("bf-stale", "stale handbook text", STALE,);
    const freshId = await seedDoc("bf-fresh", "fresh handbook text", CURRENT,);
    const lexicalId = await seedDoc("bf-lexical", "lexical handbook text", CURRENT, false,);

    const stale = await selectStaleRagDocuments(db, CURRENT, 50,);
    expect(stale,).toContain(staleId,);
    expect(stale,).not.toContain(freshId,);
    expect(stale,).not.toContain(lexicalId,);

    let calls = 0;
    const countingEmbed: EmbedFn = async (text,) => {
      calls++;
      return fakeEmbed(text,);
    };

    const summary = await backfillRagEmbeddings(db, countingEmbed, { model: CURRENT, },);
    expect(summary,).toEqual({ reindexed: 1, failed: 0, },);
    // Only the stale document's chunk was embedded.
    expect(calls,).toBe(1,);
    expect(await embeddingModels(staleId,),).toEqual([CURRENT,],);
    expect(await embeddingModels(freshId,),).toEqual([CURRENT,],);
    expect(await embeddingModels(lexicalId,),).toEqual([],);

    // Idempotent rerun: nothing stale left, provider untouched.
    const rerun = await backfillRagEmbeddings(db, countingEmbed, { model: CURRENT, },);
    expect(rerun,).toEqual({ reindexed: 0, failed: 0, },);
    expect(calls,).toBe(1,);
  });

  test("provider failure stops the sweep and marks the document failed", async () => {
    const firstId = await seedDoc("bf-down-a", "down alpha text", STALE,);
    const secondId = await seedDoc("bf-down-b", "down beta text", STALE,);

    let calls = 0;
    const downEmbed: EmbedFn = async () => {
      calls++;
      throw new Error("provider down",);
    };

    const summary = await backfillRagEmbeddings(db, downEmbed, { model: CURRENT, },);
    expect(summary,).toEqual({ reindexed: 0, failed: 1, },);
    // Stop-on-provider-down: exactly one attempt, the other stale doc untouched.
    expect(calls,).toBe(1,);
    const statuses = [await docStatus(firstId,), await docStatus(secondId,),].sort();
    expect(statuses,).toEqual(["failed", "ready",],);
    expect(await embeddingModels(firstId,),).toEqual([STALE,],);
    expect(await embeddingModels(secondId,),).toEqual([STALE,],);
  });

  test("reindex of a missing document fails with not_found", async () => {
    const result = await reindexRagDocument(db, fakeEmbed, "ragdoc_missing", { model: CURRENT, },);
    expect(result.status,).toBe("failed",);
    expect(result.reason,).toBe("not_found",);
  });
});
