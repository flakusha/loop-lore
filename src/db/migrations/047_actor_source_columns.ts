// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/db/migrations/047_actor_source_columns.ts
//
// 047_actor_source_columns - remote-source provenance on actors.
//
// Nullable text columns (no defaults, precedent 046) carrying the
// imported character's origin (source_host / source_path / source_url)
// so an update check can re-download the card without re-parsing
// settings.source. Backfilled from that JSON blob for rows imported
// before the columns existed.

import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("actors",)
    .addColumn("source_host", "text",)
    .execute();

  await database.schema
    .alterTable("actors",)
    .addColumn("source_path", "text",)
    .execute();

  await database.schema
    .alterTable("actors",)
    .addColumn("source_url", "text",)
    .execute();

  await sql`
    UPDATE actors
    SET source_host = json_extract(settings, '$.source.host'),
        source_path = json_extract(settings, '$.source.remoteId'),
        source_url = json_extract(settings, '$.source.url')
    WHERE settings IS NOT NULL
      AND json_valid(settings)
      AND json_extract(settings, '$.source.host') IS NOT NULL
  `.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("actors",)
    .dropColumn("source_host",)
    .execute();

  await database.schema
    .alterTable("actors",)
    .dropColumn("source_path",)
    .execute();

  await database.schema
    .alterTable("actors",)
    .dropColumn("source_url",)
    .execute();
}
