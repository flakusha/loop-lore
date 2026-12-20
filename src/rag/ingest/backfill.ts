// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG embedding backfill (F3/B9): re-embed documents whose stored vectors
 * were produced by a different model than the currently configured one.
 *
 * Trigger pinned by Y-8: this bounded cron sweep (mirroring
 * `memory.embed-backfill`) plus the manual per-document reindex route.
 * Idempotent: a successful pass rewrites the rows under the current model,
 * so the next sweep selects nothing. Bounded per run and
 * stop-on-provider-down, like the memory backfill.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db";
import { getLogger, } from "../../logger";
import { resolveEmbedModel, } from "../../memory/embed-provider";
import { reindexRagDocument, } from "./reindex";
import type { EmbedFn, } from "./types";

/** Documents re-indexed per run - keeps embedding-provider load predictable. */
export const RAG_BACKFILL_BATCH = 25;

/** Outcome of one backfill run. */
export interface RagBackfillSummary {
  reindexed: number;
  failed: number;
}

/** Options for one backfill sweep. */
export interface RagBackfillOptions {
  /** Model treated as current. Defaults to the configured embedding model. */
  model?: string;
  /** Maximum documents to re-index in this run. */
  limit?: number;
}

/**
 * Documents with at least one chunk vector stored under a different model
 * than `currentModel`, oldest-updated first.
 * @param db - Database handle.
 * @param currentModel - The model vectors must carry to be fresh.
 * @param limit - Maximum documents returned.
 * @returns Document ids in sweep order.
 */
export async function selectStaleRagDocuments(
  db: Kysely<DB>,
  currentModel: string,
  limit: number,
): Promise<string[]> {
  const rows = await db
    .selectFrom("rag_chunk_embeddings as e",)
    .innerJoin("rag_chunks as c", "c.id", "e.chunk_id",)
    .innerJoin("rag_documents as d", "d.id", "c.document_id",)
    .select("d.id",)
    .distinct()
    .where("e.model", "!=", currentModel,)
    .orderBy("d.updated_at", "asc",)
    .limit(limit,)
    .execute();

  return rows.map((r,) => r.id);
}

/**
 * Re-embed every stale document (stored model ≠ current), bounded per run.
 * Stops the batch at the first provider failure instead of hammering a
 * down provider once per document.
 * @param db - Database handle.
 * @param embed - Embedding function (unit-normalised vectors).
 * @param opts - Current-model and batch-size overrides.
 * @returns counts of re-indexed and failed documents
 */
export async function backfillRagEmbeddings(
  db: Kysely<DB>,
  embed: EmbedFn,
  opts: RagBackfillOptions = {},
): Promise<RagBackfillSummary> {
  const model = opts.model ?? resolveEmbedModel();
  const ids = await selectStaleRagDocuments(db, model, opts.limit ?? RAG_BACKFILL_BATCH,);

  let reindexed = 0;
  let failed = 0;
  for (const documentId of ids) {
    const result = await reindexRagDocument(db, embed, documentId, { model, },);
    if (result.status === "failed") {
      failed++;
      getLogger().debug("rag embedding backfill stopped (provider unavailable)", {
        documentId,
        reason: result.reason ?? "unknown",
      },);

      break;
    }

    reindexed++;
  }

  return { reindexed, failed, };
}
