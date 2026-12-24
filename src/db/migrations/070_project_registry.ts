// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 070_project_registry — project/worktree registry cache (P1 scoped projects).
 * CACHE, never source of truth: live `git worktree list --porcelain` outranks
 * these rows. Rows carry `probed_at` so stale entries render as last-seen.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("projects",)
    .addColumn("id", "text", (col,) => col.notNull().primaryKey(),)
    .addColumn("root", "text", (col,) => col.notNull(),)
    .addColumn("common_dir", "text", (col,) => col.notNull(),)
    .addColumn("display_name", "text", (col,) => col.notNull(),)
    .addColumn("remote_hint", "text",)
    .addColumn("created_at", "text", (col,) => col.notNull().defaultTo(sql`(datetime('now'))`,),)
    .addColumn("last_seen_at", "text", (col,) => col.notNull().defaultTo(sql`(datetime('now'))`,),)
    .addColumn("probed_at", "text",)
    .execute();

  await database.schema
    .createTable("project_worktrees",)
    .addColumn("id", "text", (col,) => col.notNull().primaryKey(),)
    .addColumn("project_id", "text", (col,) => col.notNull().references("projects.id",).onDelete("cascade",),)
    .addColumn("rel_path", "text", (col,) => col.notNull(),)
    .addColumn("abs_path", "text", (col,) => col.notNull(),)
    .addColumn("branch", "text",)
    .addColumn("head", "text",)
    .addColumn("is_master", "integer", (col,) => col.notNull().defaultTo(0,),)
    .addColumn("locked", "integer", (col,) => col.notNull().defaultTo(0,),)
    .addColumn("owner_lane", "text",)
    .addColumn("dirty_state", "text", (col,) => col.notNull().defaultTo("unknown",),)
    .addColumn("ahead", "integer",)
    .addColumn("behind", "integer",)
    .addColumn("probed_at", "text",)
    .addColumn("probe_ok", "integer", (col,) => col.notNull().defaultTo(0,),)
    .execute();

  await sql`CREATE UNIQUE INDEX idx_project_worktrees_project_rel ON project_worktrees (project_id, rel_path)`.execute(
    database,
  );

  await sql`CREATE INDEX idx_project_worktrees_project ON project_worktrees (project_id)`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_project_worktrees_project_rel`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_project_worktrees_project`.execute(database,);
  await database.schema.dropTable("project_worktrees",).execute();
  await database.schema.dropTable("projects",).execute();
}
