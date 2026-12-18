// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { uid, } from "../../../utils.js";
import type { BlogRAGSourceRow, } from "./types";

// ── RAG Sources ──────────────────────────────────────
/**
 * @param db
 * @param postId
 * @param source
 * @returns {Promise<BlogRAGSourceRow>}
 */
export async function addRAGSource(
  db: Kysely<DB>,
  postId: string,
  source: Omit<BlogRAGSourceRow, "id" | "created_at" | "post_id">,
): Promise<BlogRAGSourceRow> {
  const row = {
    id: uid(),
    post_id: postId,
    source_type: source.source_type,
    uri: source.uri,
    title: source.title,
    relevance_score: source.relevance_score,
    snippet: source.snippet,
    created_at: new Date().toISOString(),
  };

  await db.insertInto("blog_rag_sources",).values(row,).execute();
  return row;
}

/**
 * @param db
 * @param postId
 * @returns {Promise<BlogRAGSourceRow[]>}
 */
export async function getRAGSources(
  db: Kysely<DB>,
  postId: string,
): Promise<BlogRAGSourceRow[]> {
  return db
    .selectFrom("blog_rag_sources",)
    .selectAll()
    .where("post_id", "=", postId,)
    .orderBy("relevance_score", "desc",)
    .execute() as Promise<BlogRAGSourceRow[]>;
}
