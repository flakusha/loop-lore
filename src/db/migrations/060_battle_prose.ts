// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 060_battle_prose - optional LLM prose summary persisted with a terminal
 * battle so later reads serve it without spending a model call.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("battles",)
    .addColumn("prose", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("battles",).dropColumn("prose",).execute();
}
