// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 025_user_worktree_grants — one server-issued worktree assignment per user.
 * Only bare refs are stored; the command hook builds the path from the stored
 * ref and the existing scope resolver still realpaths and confines it.
 *
 * ponytail: one active grant per user (raw partial UNIQUE index); an
 * expired-but-unrevoked row still occupies that slot, so revocation is
 * explicit before re-grant. Upgrade to per-(user,ref) grants with ref-based
 * selection when multi-worktree assignment is requested.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("user_worktree_grants",)
    .addColumn("id", "text", (col,) => col.notNull().primaryKey(),)
    .addColumn("user_id", "text", (col,) => col.notNull().references("users.id",).onDelete("cascade",),)
    .addColumn("worktree_ref", "text", (col,) => col.notNull(),)
    .addColumn("granted_by", "text", (col,) => col.notNull().references("users.id",).onDelete("restrict",),)
    .addColumn("granted_at", "text", (col,) => col.notNull().defaultTo(sql`(datetime('now'))`,),)
    .addColumn("expires_at", "text",)
    .addColumn("revoked_at", "text",)
    .addColumn("revoked_by", "text", (col,) => col.references("users.id",).onDelete("restrict",),)
    .execute();

  await sql`CREATE UNIQUE INDEX idx_user_worktree_grants_active
    ON user_worktree_grants (user_id) WHERE revoked_at IS NULL
  `.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_user_worktree_grants_active`.execute(database,);
  await database.schema.dropTable("user_worktree_grants",).execute();
}
