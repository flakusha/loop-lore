// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG service facade: one small object for routes, prompt sections, and the
 * OpenWebUI ingest adapter. No DI framework - callers pass the db and the
 * optional embed/rerank hooks once.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db";
import { embedText, } from "../memory/embed-provider";
import { backfillRagEmbeddings, } from "./ingest/backfill";
import type { RagBackfillOptions, RagBackfillSummary, } from "./ingest/backfill";
import { ingestRagDocument, removeRagDocument, } from "./ingest/ingest";
import { reindexRagDocument, } from "./ingest/reindex";
import type { ReindexOptions, } from "./ingest/reindex";
import type {
  EmbedFn,
  IngestOptions,
  IngestResult,
  RagDocumentInput,
} from "./ingest/types";
import { retrieveRagContext, } from "./retrieve/retrieve";
import type { RagRerankFn, RetrievedChunk, RetrieveOpts, } from "./retrieve/types";

export * from "./ingest/ingest";

import { recordRagEmbedFailure, recordRagIngest, recordRagRetrieve, } from "../observability/rag-counters";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * RAG service facade: one small object for routes, prompt sections, and the
 * OpenWebUI ingest adapter. No DI framework - callers pass the db and the
 * optional embed/rerank hooks once.
 */
export * from "./ingest/ingest";

/** Construction options for {@link createRagService}. */
export interface RagServiceOptions {
  db: Kysely<DB>;
  /** Default query/chunk embedder (falls back to the shared provider). */
  embed?: EmbedFn;
  /** Default rerank hook (used only when a retrieve call sets `rerank`). */
  rerank?: RagRerankFn;
  /** Default embedding model recorded on ingest and filtered on retrieval. */
  model?: string;
}

/** The narrow RAG surface shared by callers. */
export interface RagService {
  retrieve(query: string, opts?: RetrieveOpts,): Promise<RetrievedChunk[]>;
  ingest(input: RagDocumentInput, options?: IngestOptions,): Promise<IngestResult>;
  remove(sourceKind: RagDocumentInput["sourceKind"], sourceId: string,): Promise<boolean>;
  reindex(documentId: string, options?: ReindexOptions,): Promise<IngestResult>;
  backfill(options?: RagBackfillOptions,): Promise<RagBackfillSummary>;
}

/**
 * Create a RAG service bound to one database and optional hooks.
 * @param options - db plus default embed/rerank/model
 * @returns retrieve/ingest facade
 */
export function createRagService(options: RagServiceOptions,): RagService {
  const retrieve = async (query: string, opts: RetrieveOpts = {},): Promise<RetrievedChunk[]> => {
    const merged: RetrieveOpts = { ...opts, };
    if (merged.embed === undefined && options.embed !== undefined) { merged.embed = options.embed; }
    if (merged.rerankFn === undefined && options.rerank !== undefined) { merged.rerankFn = options.rerank; }
    if (merged.model === undefined && options.model !== undefined) { merged.model = options.model; }
    // Counts-only observation for the opt-in /metrics RAG families: latency
    // and hit/no-hit, never the query text (RD-9).
    const startedAt = performance.now();
    try {
      const chunks = await retrieveRagContext(options.db, query, merged,);
      recordRagRetrieve(performance.now() - startedAt, chunks.length,);
      return chunks;
    } catch (err) {
      recordRagRetrieve(performance.now() - startedAt, 0,);
      throw err;
    }
  };

  const ingest = async (input: RagDocumentInput, ingestOptions: IngestOptions = {},): Promise<IngestResult> => {
    const merged: IngestOptions = { ...ingestOptions, };
    if (merged.model === undefined && options.model !== undefined) { merged.model = options.model; }
    const embed = options.embed ?? embedText;
    // Count embed failures without swallowing them: the ingest still fails.
    const countingEmbed: EmbedFn = async (text,) => {
      try {
        return await embed(text,);
      } catch (err) {
        recordRagEmbedFailure();
        throw err;
      }
    };

    const result = await ingestRagDocument(options.db, countingEmbed, input, merged,);
    if (result.status === "ingested") { recordRagIngest(result.chunks,); }
    return result;
  };

  const remove = (sourceKind: RagDocumentInput["sourceKind"], sourceId: string,) =>
    removeRagDocument(options.db, sourceKind, sourceId,);

  const reindex = (documentId: string, reindexOptions: ReindexOptions = {},): Promise<IngestResult> => {
    const merged: ReindexOptions = { ...reindexOptions, };
    if (merged.model === undefined && options.model !== undefined) { merged.model = options.model; }
    return reindexRagDocument(options.db, options.embed ?? embedText, documentId, merged,);
  };

  const backfill = (backfillOptions: RagBackfillOptions = {},): Promise<RagBackfillSummary> => {
    const merged: RagBackfillOptions = { ...backfillOptions, };
    if (merged.model === undefined && options.model !== undefined) { merged.model = options.model; }
    return backfillRagEmbeddings(options.db, options.embed ?? embedText, merged,);
  };

  return { retrieve, ingest, remove, reindex, backfill, };
}
