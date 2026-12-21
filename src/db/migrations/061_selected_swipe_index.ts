// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 061_selected_swipe_index - persist the user-selected swipe on the parent
 * message row. Nullable: NULL means no explicit selection (legacy behavior,
 * index 0). The index addresses the visible sibling set ordered by
 * swipe_index/created_at, matching GET /messages/:id/variant.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("messages",)
    .addColumn("selected_swipe_index", "integer",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("messages",).dropColumn("selected_swipe_index",).execute();
}
