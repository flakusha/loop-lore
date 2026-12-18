// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG service facade: one small object for routes, prompt sections, and the
 * OpenWebUI ingest adapter. No DI framework - callers pass the db and the
 * optional embed/rerank hooks once.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db";
import { ingestRagDocument, } from "./ingest";
import type {
  IngestOptions,
  IngestResult,
  RagDocumentInput,
  RagEmbedFn,
} from "./ingest/types";
import { retrieveRagContext, } from "./retrieve/retrieve";
import type { RagRerankFn, RetrievedChunk, RetrieveOpts, } from "./retrieve/types";

export * from "./ingest";

/** Construction options for {@link createRagService}. */
export interface RagServiceOptions {
  db: Kysely<DB>;
  /** Default query/chunk embedder (falls back to the shared provider). */
  embed?: RagEmbedFn;
  /** Default rerank hook (used only when a retrieve call sets `rerank`). */
  rerank?: RagRerankFn;
  /** Default embedding model recorded on ingest and filtered on retrieval. */
  model?: string;
}

/** The narrow RAG surface shared by callers. */
export interface RagService {
  retrieve(query: string, opts?: RetrieveOpts,): Promise<RetrievedChunk[]>;
  ingest(input: RagDocumentInput, options?: IngestOptions,): Promise<IngestResult>;
}

/**
 * Create a RAG service bound to one database and optional hooks.
 * @param options - db plus default embed/rerank/model
 * @returns retrieve/ingest facade
 */
export function createRagService(options: RagServiceOptions,): RagService {
  const retrieve = (query: string, opts: RetrieveOpts = {},): Promise<RetrievedChunk[]> => {
    const merged: RetrieveOpts = { ...opts, };
    if (merged.embed === undefined && options.embed !== undefined) { merged.embed = options.embed; }
    if (merged.rerankFn === undefined && options.rerank !== undefined) { merged.rerankFn = options.rerank; }
    if (merged.model === undefined && options.model !== undefined) { merged.model = options.model; }
    return retrieveRagContext(options.db, query, merged,);
  };

  const ingest = (input: RagDocumentInput, ingestOptions: IngestOptions = {},): Promise<IngestResult> => {
    const merged: IngestOptions = { ...ingestOptions, };
    if (merged.embed === undefined && options.embed !== undefined) { merged.embed = options.embed; }
    if (merged.model === undefined && options.model !== undefined) { merged.model = options.model; }
    return ingestRagDocument(options.db, input, merged,);
  };

  return { retrieve, ingest, };
}
