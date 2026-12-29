// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 039_data_migrations_pk_from_version — widen data_migrations identity so
 * (table_name, from_version, to_version) is representable.
 *
 * The original PK (table_name, to_version) rejected a legitimate record when
 * the same target version was reached from a different source version. The
 * runner keys isApplied/markApplied on the full triple, so the table PK must
 * match.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`
    CREATE TABLE data_migrations_new (
      table_name text NOT NULL,
      from_version integer NOT NULL,
      to_version integer NOT NULL,
      description text NOT NULL,
      applied_at text NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT pk_data_migrations PRIMARY KEY (table_name, from_version, to_version)
    )
  `.execute(database,);

  await sql`
    INSERT INTO data_migrations_new (table_name, from_version, to_version, description, applied_at)
    SELECT table_name, from_version, to_version, description, applied_at
    FROM data_migrations
  `.execute(database,);

  await sql`DROP TABLE data_migrations`.execute(database,);
  await sql`ALTER TABLE data_migrations_new RENAME TO data_migrations`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`
    CREATE TABLE data_migrations_old (
      table_name text NOT NULL,
      from_version integer NOT NULL,
      to_version integer NOT NULL,
      description text NOT NULL,
      applied_at text NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT pk_data_migrations PRIMARY KEY (table_name, to_version)
    )
  `.execute(database,);

  // Collapse to the old key (table_name,to_version); keep earliest from_version.
  await sql`
    INSERT INTO data_migrations_old (table_name, from_version, to_version, description, applied_at)
    SELECT table_name, MIN(from_version), to_version, description, MIN(applied_at)
    FROM data_migrations
    GROUP BY table_name, to_version
  `.execute(database,);

  await sql`DROP TABLE data_migrations`.execute(database,);
  await sql`ALTER TABLE data_migrations_old RENAME TO data_migrations`.execute(database,);
}
