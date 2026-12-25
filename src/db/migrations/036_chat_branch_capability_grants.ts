// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 036_chat_branch_capability_grants — spawn-time capability grants live on
 * the chat branch they were issued for (RSI amendment A4).
 *
 * One nullable text column holds the JSON string list exactly as authored at
 * spawn time. Resolution narrows it through the capability vocabulary and
 * INTERSECTS it with the principal kind's defaults; a stale row can never
 * widen what a principal kind may hold. This is NOT the per-user worktree
 * assignment in `user_worktree_grants` (migration 028).
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("chat_branches",)
    .addColumn("capability_grants", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("chat_branches",)
    .dropColumn("capability_grants",)
    .execute();
}
