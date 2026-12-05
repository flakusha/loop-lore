// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 022_lore_access_profile — per-actor lore access profile storage.
 *
 * TASK-lore-access-profile-schema-and-migration: every character/NPC carries
 * a `LoreAccessProfile` (history ∪ skills ∪ knowledge ∪ communication
 * facets, one tag list per facet) that the lore-access intersection logic
 * and the entry-side `access_tags` consume downstream.
 *
 * Nullable JSON text: rows written before this migration have no profile and
 * stay readable — a NULL column parses to the empty profile, which grants
 * nothing and hides nothing on its own.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  // One ADD COLUMN per alterTable — SQLite does not support multi-column
  // ALTER TABLE.
  await database.schema
    .alterTable("actors",)
    .addColumn("lore_access", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("actors",)
    .dropColumn("lore_access",)
    .execute();
}
