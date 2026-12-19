// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 055_scenario_assemblies_unique_version — enforce one assembly row per
 * (scenario_id, version).
 *
 * The previous non-unique index let concurrent assembly calls allocate the
 * same version. Existing duplicate rows (if any) are collapsed: the oldest row
 * per (scenario_id, version) — lowest rowid — is kept and the later rows are
 * dropped before the unique index is created.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`
    DELETE FROM "scenario_assemblies"
    WHERE rowid NOT IN (
      SELECT MIN(rowid) FROM "scenario_assemblies"
      GROUP BY "scenario_id", "version"
    )
  `.execute(database,);

  await sql`DROP INDEX IF EXISTS "idx_scenario_assemblies_scenario_version"`.execute(database,);
  await sql`CREATE UNIQUE INDEX "uq_scenario_assemblies_scenario_version" on "scenario_assemblies" ("scenario_id", "version")`
    .execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS "uq_scenario_assemblies_scenario_version"`.execute(database,);
  await sql`CREATE INDEX "idx_scenario_assemblies_scenario_version" on "scenario_assemblies" ("scenario_id", "version")`
    .execute(database,);
}
