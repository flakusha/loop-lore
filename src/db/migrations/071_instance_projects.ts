// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 071_instance_projects — instance enrolment registry (D-5).
 * One row per (instance, project) enrolment: `caps` is a JSON string array,
 * `last_heartbeat_at` the last announce/heartbeat ISO stamp. Staleness is
 * computed at read time from the heartbeat age; rows are never swept.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("instance_projects",)
    .addColumn("instance_id", "text", (col,) => col.notNull(),)
    .addColumn("project_id", "text", (col,) => col.notNull().references("projects.id",).onDelete("cascade",),)
    .addColumn("caps", "text", (col,) => col.notNull().defaultTo("[]",),)
    .addColumn("last_heartbeat_at", "text", (col,) => col.notNull(),)
    .addPrimaryKeyConstraint("pk_instance_projects", ["instance_id", "project_id",],)
    .execute();

  await sql`CREATE INDEX idx_instance_projects_heartbeat ON instance_projects (last_heartbeat_at)`.execute(database,);
  await sql`CREATE INDEX idx_instance_projects_project ON instance_projects (project_id)`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_instance_projects_heartbeat`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_instance_projects_project`.execute(database,);
  await database.schema.dropTable("instance_projects",).execute();
}
