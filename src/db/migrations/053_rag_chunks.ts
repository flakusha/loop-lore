// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 053_rag_chunks - document RAG storage primitives.
 *
 * Three tables plus one FTS5 index:
 * - `rag_documents`: one row per source document. `id` derives from the
 *   source identity (kind + id), so re-ingesting a source updates the same
 *   row; `content_hash` records the stored version and drives the no-op
 *   fast path. `(source_kind, source_id)` is unique.
 * - `rag_chunks`: ordered text segments of a document; `(document_id,
 *   chunk_index)` is unique and the FK cascades, so deleting a document
 *   drops its chunks.
 * - `rag_chunk_embeddings`: one vector per chunk (PK = `chunk_id`, cascade
 *   with the chunk). Model and dimensions are stored beside the blob so
 *   retrieval never compares vectors from different models.
 * - `rag_chunks_fts`: FTS5 index over chunk content for lexical candidates.
 *   Triggers keep it in lock-step with `rag_chunks`, including deletes
 *   caused by the document cascade.
 *
 * Scope columns are nullable on purpose: a document may be unscoped
 * (admin / manual) or bound to a user, world or chat; retrieval filters on
 * them. `visibility` defaults to `private` (deny by default).
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("rag_documents",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("source_kind", "text", (col,) => col.notNull(),)
    .addColumn("source_id", "text", (col,) => col.notNull(),)
    .addColumn("source_uri", "text",)
    .addColumn("title", "text",)
    .addColumn("content_hash", "text", (col,) => col.notNull(),)
    .addColumn("mime_type", "text",)
    .addColumn("byte_size", "integer",)
    .addColumn("scope_user_id", "text",)
    .addColumn("scope_world_id", "text",)
    .addColumn("scope_chat_id", "text",)
    .addColumn("visibility", "text", (col,) => col.defaultTo("private",).notNull(),)
    .addColumn("status", "text", (col,) => col.notNull(),)
    .addColumn("chunk_count", "integer", (col,) => col.defaultTo(0,).notNull(),)
    .addColumn("token_count", "integer",)
    .addColumn("meta_json", "text", (col,) => col.defaultTo(sql`('{}')`,).notNull(),)
    .addColumn("created_at", "integer", (col,) => col.notNull(),)
    .addColumn("updated_at", "integer", (col,) => col.notNull(),)
    .execute();

  // One document per source: the ingest upsert keys on this pair.
  await sql`CREATE UNIQUE INDEX "uq_rag_documents_source" on "rag_documents" ("source_kind", "source_id")`
    .execute(database,);

  await database.schema
    .createTable("rag_chunks",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn(
      "document_id",
      "text",
      (col,) => col.notNull().references("rag_documents.id",).onDelete("cascade",),
    )
    .addColumn("chunk_index", "integer", (col,) => col.notNull(),)
    .addColumn("content", "text", (col,) => col.notNull(),)
    .addColumn("content_hash", "text", (col,) => col.notNull(),)
    .addColumn("token_estimate", "integer", (col,) => col.notNull(),)
    .addColumn("start_offset", "integer",)
    .addColumn("end_offset", "integer",)
    .addColumn("meta_json", "text", (col,) => col.defaultTo(sql`('{}')`,).notNull(),)
    .addColumn("created_at", "integer", (col,) => col.notNull(),)
    .execute();

  // Ordered chunks per document; also the lookup index for the cascade.
  await sql`CREATE UNIQUE INDEX "uq_rag_chunks_document_index" on "rag_chunks" ("document_id", "chunk_index")`
    .execute(database,);

  await database.schema
    .createTable("rag_chunk_embeddings",)
    .addColumn(
      "chunk_id",
      "text",
      (col,) => col.primaryKey().references("rag_chunks.id",).onDelete("cascade",),
    )
    .addColumn("model", "text", (col,) => col.notNull(),)
    .addColumn("dimensions", "integer", (col,) => col.notNull(),)
    .addColumn("vector_blob", "blob", (col,) => col.notNull(),)
    .addColumn("created_at", "integer", (col,) => col.notNull(),)
    .execute();

  // Porter stemming matches the other content indexes (messages_fts,
  // memories_fts); `chunk_id`/`document_id` are UNINDEXED payload columns.
  await sql`CREATE VIRTUAL TABLE rag_chunks_fts USING fts5(
    chunk_id UNINDEXED,
    document_id UNINDEXED,
    content,
    tokenize = 'porter unicode61'
  )`.execute(database,);

  await sql`CREATE TRIGGER rag_chunks_fts_ai
    AFTER INSERT ON rag_chunks BEGIN
      INSERT INTO rag_chunks_fts(chunk_id, document_id, content)
      VALUES (new.id, new.document_id, new.content);
    END`.execute(database,);

  await sql`CREATE TRIGGER rag_chunks_fts_au
    AFTER UPDATE OF content ON rag_chunks BEGIN
      DELETE FROM rag_chunks_fts WHERE chunk_id = old.id;
      INSERT INTO rag_chunks_fts(chunk_id, document_id, content)
      VALUES (new.id, new.document_id, new.content);
    END`.execute(database,);

  await sql`CREATE TRIGGER rag_chunks_fts_ad
    AFTER DELETE ON rag_chunks BEGIN
      DELETE FROM rag_chunks_fts WHERE chunk_id = old.id;
    END`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  // FTS triggers must go before their virtual table; shadow tables cascade.
  await sql`DROP TRIGGER IF EXISTS rag_chunks_fts_ad`.execute(database,);
  await sql`DROP TRIGGER IF EXISTS rag_chunks_fts_au`.execute(database,);
  await sql`DROP TRIGGER IF EXISTS rag_chunks_fts_ai`.execute(database,);
  await sql`DROP TABLE IF EXISTS rag_chunks_fts`.execute(database,);
  await database.schema.dropTable("rag_chunk_embeddings",).execute();
  await database.schema.dropTable("rag_chunks",).execute();
  await database.schema.dropTable("rag_documents",).execute();
}
