// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** 047_harness_external_transcripts - admin-gated external transcript import snapshots. */
import { type Kysely, sql, } from "kysely";

export async function up(db: Kysely<unknown>,): Promise<void> {
  await db.schema
    .createTable("harness_external_transcripts",)
    .addColumn("id", "text", (col,) => col.primaryKey().notNull(),)
    .addColumn("source_kind", "text", (col,) => col.notNull(),)
    .addColumn("source_locator_hash", "text", (col,) => col.notNull(),)
    .addColumn("source_session_id", "text",)
    .addColumn("source_locator", "text", (col,) => col.notNull(),)
    .addColumn("source_workspace", "text",)
    .addColumn("source_mtime_ms", "integer",)
    .addColumn("source_size_bytes", "integer",)
    .addColumn("format", "text", (col,) => col.notNull(),)
    .addColumn("format_version", "integer", (col,) => col.notNull().defaultTo(1,),)
    .addColumn("redaction_mode", "text", (col,) => col.notNull().defaultTo("strict",),)
    .addColumn("content_sha256", "text", (col,) => col.notNull(),)
    .addColumn("normalized_json", "text", (col,) => col.notNull(),)
    .addColumn("status", "text", (col,) => col.notNull().defaultTo("imported",),)
    .addColumn("error", "text",)
    .addColumn("imported_by", "text",)
    .addColumn("imported_at", "text", (col,) => col.notNull(),)
    .execute();

  await db.schema
    .createIndex("harness_external_transcripts_idempotency_idx",)
    .on("harness_external_transcripts",)
    .columns(["source_kind", "source_locator_hash", "content_sha256",],)
    .unique()
    .execute();
}

export async function down(db: Kysely<unknown>,): Promise<void> {
  await db.schema.dropIndex("harness_external_transcripts_idempotency_idx",).execute();
  await db.schema.dropTable("harness_external_transcripts",).execute();
}
