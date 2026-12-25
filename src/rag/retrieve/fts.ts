// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lexical RAG retrieval over the `rag_chunks_fts` FTS5 index.
 *
 * The MATCH expression is always built from quoted alphanumeric terms, so
 * user input can never reach FTS5 as raw query syntax (no operator or column
 * injection, no syntax errors on punctuation).
 */
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import type { DB, } from "../../db";
import { bm25ToScore, } from "../../search/rank";
import { buildRetrieveScopeClause, type FtsCandidate, type NormalizedRetrieveScope, } from "./types";

/** Upper bound on terms taken from one query. */
export const MAX_FTS_TERMS = 32;

const TERM_PATTERN = /[\p{L}\p{N}_]+/gu;

/**
 * Turn arbitrary user text into a safe FTS5 MATCH expression.
 *
 * Every term is double-quoted and terms are joined with OR, so punctuation,
 * quotes, and FTS operators in the input are treated as separators only.
 * @param query - raw user query
 * @returns MATCH expression, or null when the query has no usable terms
 */
export function sanitizeFtsMatchQuery(query: string,): string | null {
  if (typeof query !== "string") { return null; }
  const terms: string[] = [];
  for (const match of query.normalize("NFKC",).matchAll(TERM_PATTERN,)) {
    terms.push(match[0],);
    if (terms.length >= MAX_FTS_TERMS) { break; }
  }

  if (terms.length === 0) { return null; }
  return terms.map((term,) => `"${term}"`).join(" OR ",);
}

/**
 * Query scoped lexical candidates from the chunk FTS index.
 *
 * `bm25()` is negated into the shared non-negative rank and normalized by
 * {@link bm25ToScore}; ties break on chunk id for determinism.
 * @param db - typed Kysely instance
 * @param scope - normalized scope (already default-deny checked)
 * @param query - raw user query
 * @param limit - max candidates
 * @returns lexical candidates ordered by descending score
 */
export async function searchFtsCandidates(
  db: Kysely<DB>,
  scope: NormalizedRetrieveScope,
  query: string,
  limit: number,
): Promise<FtsCandidate[]> {
  const match = sanitizeFtsMatchQuery(query,);
  if (match === null || limit <= 0) { return []; }

  const rows = await sql<{ chunk_id: string; rank: number }>`
    SELECT rag_chunks_fts.chunk_id AS chunk_id, bm25(rag_chunks_fts) AS rank
    FROM rag_chunks_fts
    JOIN rag_chunks c ON c.id = rag_chunks_fts.chunk_id
    JOIN rag_documents d ON d.id = c.document_id
    WHERE rag_chunks_fts MATCH ${match}
      AND d.status = 'ready'
      AND ${buildRetrieveScopeClause(scope,)}
    ORDER BY rank ASC, rag_chunks_fts.chunk_id ASC
    LIMIT ${limit}
  `.execute(db,);

  return rows.rows.map((row,) => ({
    chunkId: row.chunk_id,
    score: bm25ToScore(-row.rank,),
  }));
}
