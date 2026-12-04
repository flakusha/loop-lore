// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 024_harness_queue_turns_worktree_ref — durable worktree identity for a
 * queued harness turn. The nullable column keeps pre-024 rows on the old
 * process-cwd behavior; a canonical branch ref (never a raw path) is stored
 * on rows whose turn must run in a `tree/<branch>` worktree.
 *
 * 023 is deliberately left to the unlanded harness-shortlist lane.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .addColumn("worktree_ref", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .dropColumn("worktree_ref",)
    .execute();
}
