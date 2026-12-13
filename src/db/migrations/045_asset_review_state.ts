// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 045_asset_review_state — persisted per-asset review state.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("asset_reviews",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("asset_id", "text", (col,) => col.notNull().references("assets.id",).onDelete("cascade",),)
    .addColumn("state", "text", (col,) => col.defaultTo("none",).notNull(),)
    .addColumn("reviewer_id", "text", (col,) => col.references("users.id",),)
    .addColumn("reason", "text",)
    .addColumn("created_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .addColumn("updated_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .execute();

  await sql`CREATE INDEX "idx_asset_reviews_asset_id" on "asset_reviews" ("asset_id")`.execute(database,);
  await sql`CREATE INDEX "idx_asset_reviews_state" on "asset_reviews" ("state")`.execute(database,);

  try {
    await database.schema.alterTable("assets",).addColumn("license", "text",).execute();
  } catch { /* exists */ }

  try {
    await database.schema.alterTable("assets",).addColumn("attribution", "text",).execute();
  } catch { /* exists */ }
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("asset_reviews",).execute();
}
