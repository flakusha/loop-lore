// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG ingestion contracts shared by the ingest pipeline and its callers.
 */

/** Where a document came from. Extend when an adapter introduces a new kind. */
export type RagSourceKind =
  | "openwebui_knowledge"
  | "asset_text"
  | "manual";

/** Optional ownership scope stored on the document row. */
export interface RagScope {
  userId?: string;
  worldId?: string;
  chatId?: string;
}

/** One document handed to `ingestRagDocument`. */
export interface RagDocumentInput {
  sourceKind: RagSourceKind;
  sourceId: string;
  title?: string;
  sourceUri?: string;
  text: string;
  mimeType?: string;
  scope?: RagScope;
  meta?: Record<string, unknown>;
}

/**
 * Embedding function contract. Must return a unit-normalised vector (as
 * `embedText` does) so cosine similarity stays a plain dot product.
 */
export type EmbedFn = (text: string,) => Promise<Float32Array>;

/** Tuning knobs for one ingest call. */
export interface IngestOptions {
  /** Embedding model recorded on every vector row. Defaults to the configured model. */
  model?: string;
  /** Chunk size ceiling in characters. */
  maxChunkChars?: number;
  /** Characters repeated from the previous chunk. */
  overlapChars?: number;
  /** When false, store chunks lexically without calling the embedder. Defaults to true. */
  embeddings?: boolean;
  /** Per-document chunk ceiling. Defaults to MAX_INGEST_CHUNKS_PER_DOC (2000). */
  maxChunksPerDoc?: number;
}

/** Outcome of one ingest call. */
export interface IngestResult {
  /** Stable document id (derived from source identity); "" when sourceId was empty. */
  documentId: string;
  status: "ingested" | "unchanged" | "failed";
  /** Chunk rows stored for the current content (0 on failure). */
  chunks: number;
  /** Chunk ids that received an embedding (empty for unchanged/failed). */
  embeddingIds: string[];
  /** Machine-readable failure reason when status is "failed". */
  reason?: string;
}
