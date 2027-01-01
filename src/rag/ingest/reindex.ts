// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG document reindex (F3): re-embed a document's stored chunk content
 * with the current embedding model.
 *
 * Mirrors the ingest pipeline's shape: embed OUTSIDE the transaction so a
 * provider failure leaves the previous vectors untouched (the document is
 * marked `failed`, F3 status writer), then swap vectors in one transaction.
 * Chunk rows themselves never change, so FTS and offsets stay as ingested.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db";
import { resolveEmbedModel, } from "../../memory/embed-provider";
import { safeFromUint8Array, } from "../../utils/safe-buffer";
import type { EmbedFn, IngestResult, } from "./types";

/**
 * Default per-document chunk ceiling for one reindex pass (RQ-5 budget);
 * overridable via ReindexOptions.maxChunksPerDoc.
 */
export const MAX_REINDEX_CHUNKS = 2000;

/** Options for one reindex call. */
export interface ReindexOptions {
  /** Embedding model recorded on the new vector rows. Defaults to the configured model. */
  model?: string;
  /** Per-document chunk ceiling. Defaults to MAX_REINDEX_CHUNKS (2000). */
  maxChunksPerDoc?: number;
}

/**
 * Re-embed every stored chunk of one document with the current model.
 * @param db - Database handle.
 * @param embed - Embedding function (unit-normalised vectors).
 * @param documentId - `rag_documents.id` to re-embed.
 * @param opts - Model override.
 * @returns `ingested` with the new embedding ids, or `failed` with a reason
 * (`not_found`, `empty_content`, `chunk_budget_exceeded`, `embedding_failed: …`).
 * @throws When a database write fails; the transaction rolls back.
 */
export async function reindexRagDocument(
  db: Kysely<DB>,
  embed: EmbedFn,
  documentId: string,
  opts: ReindexOptions = {},
): Promise<IngestResult> {
  const doc = await db
    .selectFrom("rag_documents",)
    .select(["id", "status",],)
    .where("id", "=", documentId,)
    .executeTakeFirst();

  if (!doc) { return { documentId, status: "failed", chunks: 0, embeddingIds: [], reason: "not_found", }; }

  const chunks = await db
    .selectFrom("rag_chunks",)
    .select(["id", "content",],)
    .where("document_id", "=", documentId,)
    .orderBy("chunk_index", "asc",)
    .execute();

  if (chunks.length === 0) {
    return { documentId, status: "failed", chunks: 0, embeddingIds: [], reason: "empty_content", };
  }

  const maxChunksPerDoc = opts.maxChunksPerDoc ?? MAX_REINDEX_CHUNKS;
  if (chunks.length > maxChunksPerDoc) {
    return {
      documentId,
      status: "failed",
      chunks: chunks.length,
      embeddingIds: [],
      reason: "chunk_budget_exceeded",
    };
  }

  const model = opts.model ?? resolveEmbedModel();
  const vectors: Float32Array[] = [];
  try {
    for (const chunk of chunks) { vectors.push(await embed(chunk.content,),); }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error,);
    // Status writer (F3): a document whose re-embed failed reads `failed`
    // until a later pass succeeds; stored vectors stay untouched above.
    await db
      .updateTable("rag_documents",)
      .set({ status: "failed", },)
      .where("id", "=", documentId,)
      .execute();

    return {
      documentId,
      status: "failed",
      chunks: chunks.length,
      embeddingIds: [],
      reason: `embedding_failed: ${message}`,
    };
  }

  const now = Math.floor(Date.now() / 1000,);
  const embeddingIds: string[] = [];
  await db.transaction().execute(async (trx,) => {
    await trx
      .deleteFrom("rag_chunk_embeddings",)
      .where("chunk_id", "in", chunks.map((c,) => c.id),)
      .execute();

    for (const [index, chunk,] of chunks.entries()) {
      const vector = vectors[index];
      if (!vector) { throw new Error(`Missing embedding for chunk ${chunk.id}.`,); }
      const sized = safeFromUint8Array(new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength,),);
      if (!sized.ok) { throw sized.error; }
      await trx
        .insertInto("rag_chunk_embeddings",)
        .values({
          chunk_id: chunk.id,
          model,
          dimensions: vector.length,
          vector_blob: sized.buffer,
          created_at: now,
        },)
        .execute();

      embeddingIds.push(chunk.id,);
    }

    await trx
      .updateTable("rag_documents",)
      .set({ status: "ready", updated_at: now, },)
      .where("id", "=", documentId,)
      .execute();
  },);

  return { documentId, status: "ingested", chunks: chunks.length, embeddingIds, };
}
