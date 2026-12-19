// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Embedding backfill (CM-embedding-writer).
 *
 * The extraction pipeline indexes memories as they are stored; this pass
 * closes the gap for rows created elsewhere (carry, promotion, harness
 * recall) or stored while the embedding provider was unreachable. Bounded
 * per run and failure-tolerant: an unavailable provider stops the batch
 * instead of failing the cron tick.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db";
import { getLogger, } from "../logger";
import { embedText, storeEmbedding, } from "./embeddings";

/** Rows indexed per run - keeps the embedding provider load predictable. */
export const EMBED_BACKFILL_BATCH = 50;

/** Outcome of one backfill run. */
export interface EmbedBackfillSummary {
  embedded: number;
  failed: number;
}

/**
 * Index committed memories that have no stored vector yet, oldest first.
 * @param db - Kysely handle
 * @param limit - maximum rows to index in this run
 * @returns counts of indexed and failed rows
 */
export async function backfillMemoryEmbeddings(
  db: Kysely<DB>,
  limit = EMBED_BACKFILL_BATCH,
): Promise<EmbedBackfillSummary> {
  const rows = await selectUnindexedMemories(db, limit,);

  let embedded = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const vector = await embedText(row.content,);
      await storeEmbedding(db, row.id, vector,);
      embedded++;
    } catch (err) {
      failed++;
      getLogger().debug("memory embedding backfill stopped (provider unavailable)", {
        memoryId: row.id,
        err: err instanceof Error ? err.message : String(err,),
      },);

      // Provider down: stop instead of hammering it once per row.
      break;
    }
  }

  return { embedded, failed, };
}

/**
 * Committed memories with no stored vector, oldest first.
 * @param db - Kysely handle
 * @param limit - maximum rows returned
 * @returns id + content of each unindexed memory
 */
export async function selectUnindexedMemories(
  db: Kysely<DB>,
  limit: number,
): Promise<Array<{ id: string; content: string }>> {
  return await db
    .selectFrom("actor_memories as m",)
    .leftJoin("memory_embeddings as e", "e.memory_id", "m.id",)
    .select(["m.id", "m.content",],)
    .where("e.memory_id", "is", null,)
    .where("m.review_status", "=", "committed",)
    .orderBy("m.created_at", "asc",)
    .limit(limit,)
    .execute();
}
