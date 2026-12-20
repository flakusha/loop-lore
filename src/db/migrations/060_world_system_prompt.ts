// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 060_world_system_prompt — world-level global directive on `worlds`.
 *
 * Nullable free text; NULL = no world directive. Precedence in the system
 * section: caller override > chat prompt_override > world directive >
 * character_world_setup override > actor > registry
 * (FEAT-world-level-global-directive-system-prompt-field).
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("worlds",).addColumn("system_prompt", "text", (col,) => col,).execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("worlds",).dropColumn("system_prompt",).execute();
}
