// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 059_harness_usage_flavor — nullable harness flavor discriminator on usage rows.
 *
 * Forward-only attribution: rows written before this migration keep NULL and
 * readers fall back to the profile config mapping.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("harness_runs",).addColumn("flavor", "text", (col,) => col,).execute();
  await database.schema.alterTable("harness_calls",).addColumn("flavor", "text", (col,) => col,).execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("harness_calls",).dropColumn("flavor",).execute();
  await database.schema.alterTable("harness_runs",).dropColumn("flavor",).execute();
}
