// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 029_grading_characteristics — additive foundation for shadow grading.
 *
 * `grading_runs` records one idempotent grading pass; `model_characteristics`
 * stores the rolled-up per-(provider, model, profile, ...) verdict for a time
 * window. Numeric and JSON columns stay NULL when unobserved: NULL means
 * "no data", never zero or an empty result. JSON columns hold ids/hashes only,
 * never raw prompt or response content.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("grading_runs",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("kind", "text", (col,) => col.notNull(),)
    .addColumn("status", "text", (col,) => col.notNull(),)
    .addColumn("rubric_version", "text", (col,) => col.notNull(),)
    .addColumn("filter_json", "text",)
    .addColumn("source_cursor_from", "text",)
    .addColumn("source_cursor_to", "text",)
    .addColumn("idempotency_key", "text", (col,) => col.notNull(),)
    .addColumn("started_at", "text", (col,) => col.notNull(),)
    .addColumn("finished_at", "text",)
    .addColumn("stats_json", "text",)
    .addColumn("created_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .addColumn("created_by", "text",)
    .execute();

  await sql`CREATE UNIQUE INDEX "idx_grading_runs_idempotency_key"
    ON "grading_runs" ("idempotency_key")`.execute(database,);

  await database.schema
    .createTable("model_characteristics",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("provider", "text", (col,) => col.notNull(),)
    .addColumn("model", "text", (col,) => col.notNull(),)
    .addColumn("profile", "text", (col,) => col.notNull(),)
    .addColumn("tier", "text", (col,) => col.notNull(),)
    .addColumn("task_type", "text", (col,) => col.notNull(),)
    .addColumn("surface", "text", (col,) => col.notNull(),)
    .addColumn("context_band", "text", (col,) => col.notNull(),)
    .addColumn("verdict", "text", (col,) => col.notNull(),)
    .addColumn("confidence", "real",)
    .addColumn("sample_count", "integer",)
    .addColumn("use_scenario_tags_json", "text",)
    .addColumn("pitfall_tags_json", "text",)
    .addColumn("evidence_refs_json", "text",)
    .addColumn("quality_score", "real",)
    .addColumn("error_rate", "real",)
    .addColumn("latency_p50_ms", "real",)
    .addColumn("latency_p95_ms", "real",)
    .addColumn("cost_per_1k_observed", "real",)
    .addColumn("window_start", "text", (col,) => col.notNull(),)
    .addColumn("window_end", "text", (col,) => col.notNull(),)
    .addColumn("last_graded_at", "text",)
    .addColumn("rubric_version", "text", (col,) => col.notNull(),)
    .addColumn("source", "text",)
    .execute();

  await sql`CREATE UNIQUE INDEX "idx_model_characteristics_window"
    ON "model_characteristics"
    ("provider", "model", "profile", "tier", "task_type", "surface", "context_band", "rubric_version", "window_start", "window_end")`
    .execute(database,);

  await sql`CREATE INDEX "idx_model_characteristics_last_graded_at"
    ON "model_characteristics" ("last_graded_at")`.execute(database,);

  await sql`CREATE INDEX "idx_model_characteristics_provider_model"
    ON "model_characteristics" ("provider", "model")`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("model_characteristics",).execute();
  await database.schema.dropTable("grading_runs",).execute();
}
