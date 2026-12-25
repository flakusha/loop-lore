// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 069_chat_backgrounds_world_id — nullable world scope for chat backgrounds.
 *
 * Lets a background act as a world default between the location and global
 * fallback tiers. NULL keeps existing rows global/location-scoped; deleting a
 * world clears the scope without deleting the background.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("chat_backgrounds",)
    .addColumn("world_id", "text", (col,) => col.references("worlds.id",).onDelete("set null",),)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("chat_backgrounds",).dropColumn("world_id",).execute();
}
