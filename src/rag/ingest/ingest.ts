// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG document ingestion - idempotent and transactional.
 *
 * One call stores (or refreshes) exactly one source document:
 * 1. Normalise line endings and hash the text.
 * 2. Short-circuit when the stored hash already matches (no writes at all).
 * 3. Chunk and embed OUTSIDE the transaction, so a failed embedding call
 *    leaves the previous stored version untouched.
 * 4. In one transaction: upsert the document, delete its old chunks
 *    (cascading embeddings and FTS rows), insert the new chunks and their
 *    vectors, then record counts.
 *
 * Document ids derive from source identity and chunk ids from document +
 * index + content hash, so reruns are deterministic and idempotent.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db";
import { resolveEmbedModel, } from "../../memory/embed-provider";
import { recordRagEmbedFailure, recordRagIngest, } from "../../observability/rag-counters";
import { jsonStringifyOr, } from "../../utils";
import { safeFromUint8Array, } from "../../utils/safe-buffer";
import { chunkText, } from "./chunk";
import { hashText, } from "./hash";
import type { EmbedFn, IngestOptions, IngestResult, RagDocumentInput, RagSourceKind, } from "./types";

const encoder = new TextEncoder();

// ponytail: 2000-chunk/doc budget constant (RQ-5); move to the F4 `rag` config section when it lands.
export const MAX_INGEST_CHUNKS_PER_DOC = 2000;

/**
 * @param reason
 * @param documentId
 */
function failed(reason: string, documentId = "",): IngestResult {
  return { documentId, status: "failed", chunks: 0, embeddingIds: [], reason, };
}

/**
 * Ingest one document: chunk, embed and store it, replacing any stale version.
 * @param db - Database handle.
 * @param embed - Embedding function (unit-normalised vectors).
 * @param input - Document content and provenance.
 * @param opts - Model and chunking overrides.
 * @throws When a database write fails; the transaction rolls back.
 * @returns Outcome: `ingested`, `unchanged` (same content hash) or `failed`.
 */
export async function ingestRagDocument(
  db: Kysely<DB>,
  embed: EmbedFn,
  input: RagDocumentInput,
  opts: IngestOptions = {},
): Promise<IngestResult> {
  const sourceId = input.sourceId.trim();
  if (!sourceId) { return failed("missing_source_id",); }

  const documentId = `ragdoc_${hashText(`${input.sourceKind}\u0000${sourceId}`,)}`;
  const text = input.text.replace(/\r\n?/gu, "\n",);
  if (!text.trim()) { return failed("empty_content", documentId,); }
  const contentHash = hashText(text,);

  const existing = await db
    .selectFrom("rag_documents",)
    .select(["content_hash", "status", "chunk_count", "scope_user_id", "scope_world_id", "scope_chat_id",],)
    .where("id", "=", documentId,)
    .executeTakeFirst();

  if (existing?.content_hash === contentHash && existing.status === "ready") {
    // Identical content: no chunk/embed writes. Scope is document state,
    // though — a producer re-stamp (e.g. an asset gaining a world link)
    // refreshes the scope columns in place.
    const scopeUserId = input.scope?.userId ?? null;
    const scopeWorldId = input.scope?.worldId ?? null;
    const scopeChatId = input.scope?.chatId ?? null;
    if (
      existing.scope_user_id !== scopeUserId ||
      existing.scope_world_id !== scopeWorldId ||
      existing.scope_chat_id !== scopeChatId
    ) {
      await db.updateTable("rag_documents",)
        .set({ scope_user_id: scopeUserId, scope_world_id: scopeWorldId, scope_chat_id: scopeChatId, },)
        .where("id", "=", documentId,)
        .execute();
    }

    return { documentId, status: "unchanged", chunks: existing.chunk_count, embeddingIds: [], };
  }

  const chunks = chunkText(text, { maxChars: opts.maxChunkChars, overlapChars: opts.overlapChars, },);
  if (chunks.length === 0) { return failed("empty_content", documentId,); }
  if (chunks.length > MAX_INGEST_CHUNKS_PER_DOC) {
    return failed(
      `chunk_budget_exceeded: ${chunks.length} chunks exceeds ${MAX_INGEST_CHUNKS_PER_DOC}-chunk per-document limit`,
      documentId,
    );
  }

  const model = opts.model ?? resolveEmbedModel();
  const storeEmbeddings = opts.embeddings !== false;
  const vectors: Float32Array[] = [];
  if (storeEmbeddings) {
    try {
      for (const chunk of chunks) { vectors.push(await embed(chunk.content,),); }
    } catch (error) {
      recordRagEmbedFailure();
      const message = error instanceof Error ? error.message : String(error,);
      return failed(`embedding_failed: ${message}`, documentId,);
    }
  }

  const now = Math.floor(Date.now() / 1000,);
  const tokenCount = chunks.reduce((sum, chunk,) => sum + chunk.tokenEstimate, 0,);
  const embeddingIds: string[] = [];

  await db.transaction().execute(async (trx,) => {
    await trx
      .insertInto("rag_documents",)
      .values({
        id: documentId,
        source_kind: input.sourceKind,
        source_id: sourceId,
        source_uri: input.sourceUri ?? null,
        title: input.title ?? null,
        content_hash: contentHash,
        mime_type: input.mimeType ?? null,
        byte_size: encoder.encode(text,).length,
        scope_user_id: input.scope?.userId ?? null,
        scope_world_id: input.scope?.worldId ?? null,
        scope_chat_id: input.scope?.chatId ?? null,
        status: "ready",
        chunk_count: chunks.length,
        token_count: tokenCount,
        meta_json: jsonStringifyOr(input.meta ?? {},),
        created_at: now,
        updated_at: now,
      },)
      .onConflict((oc,) =>
        oc.column("id",).doUpdateSet({
          source_uri: input.sourceUri ?? null,
          title: input.title ?? null,
          content_hash: contentHash,
          mime_type: input.mimeType ?? null,
          byte_size: encoder.encode(text,).length,
          scope_user_id: input.scope?.userId ?? null,
          scope_world_id: input.scope?.worldId ?? null,
          scope_chat_id: input.scope?.chatId ?? null,
          status: "ready",
          chunk_count: chunks.length,
          token_count: tokenCount,
          meta_json: jsonStringifyOr(input.meta ?? {},),
          updated_at: now,
        },)
      )
      .execute();

    // Drop the previous version first: the cascade clears its embeddings and
    // the FTS delete trigger clears its index rows.
    await trx.deleteFrom("rag_chunks",).where("document_id", "=", documentId,).execute();

    for (const chunk of chunks) {
      const chunkHash = hashText(chunk.content,);
      const chunkId = `ragchunk_${hashText(`${documentId}\u0000${chunk.index}\u0000${chunkHash}`,)}`;
      await trx
        .insertInto("rag_chunks",)
        .values({
          id: chunkId,
          document_id: documentId,
          chunk_index: chunk.index,
          content: chunk.content,
          content_hash: chunkHash,
          token_estimate: chunk.tokenEstimate,
          start_offset: chunk.startOffset,
          end_offset: chunk.endOffset,
          created_at: now,
        },)
        .execute();

      if (storeEmbeddings) {
        const vector = vectors[chunk.index];
        if (!vector) { throw new Error(`Missing embedding for chunk ${chunk.index}.`,); }
        const sized = safeFromUint8Array(new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength,),);
        if (!sized.ok) { throw sized.error; }
        await trx
          .insertInto("rag_chunk_embeddings",)
          .values({
            chunk_id: chunkId,
            model,
            dimensions: vector.length,
            vector_blob: sized.buffer,
            created_at: now,
          },)
          .execute();

        embeddingIds.push(chunkId,);
      }
    }
  },);

  recordRagIngest(chunks.length,);
  return { documentId, status: "ingested", chunks: chunks.length, embeddingIds, };
}

/**
 * Remove the stored document for one source identity (chunks, embeddings
 * and FTS rows cascade). Idempotent: false when nothing was stored.
 * @param db - Database handle.
 * @param sourceKind - document source kind
 * @param sourceId - document source id (trimmed like ingest)
 * @returns true when a document row was deleted
 */
export async function removeRagDocument(
  db: Kysely<DB>,
  sourceKind: RagSourceKind,
  sourceId: string,
): Promise<boolean> {
  const trimmed = sourceId.trim();
  if (!trimmed) { return false; }

  const documentId = `ragdoc_${hashText(`${sourceKind}\u0000${trimmed}`,)}`;
  const result = await db.deleteFrom("rag_documents",).where("id", "=", documentId,).executeTakeFirst();
  return Number(result.numDeletedRows,) > 0;
}
