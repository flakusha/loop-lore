// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, sql, } from "kysely";
import { createSqliteDialect, } from "../index";
import { down, up, } from "../migrations/041_data_migrations_pk_from_version";

interface DataMigrationRow {
  table_name: string;
  from_version: number;
  to_version: number;
  description: string;
  applied_at: string;
}

function createDb(): { db: Kysely<unknown>; sqlite: Database } {
  const sqlite = new Database(":memory:",);
  const db = new Kysely<unknown>({ dialect: createSqliteDialect(sqlite,), },);
  return { db, sqlite, };
}

async function createOldShape(db: Kysely<unknown>,): Promise<void> {
  // Pre-039 shape: PK is (table_name, to_version) — cannot represent the same
  // target reached from different source versions.
  await sql`
    CREATE TABLE data_migrations (
      table_name text NOT NULL,
      from_version integer NOT NULL,
      to_version integer NOT NULL,
      description text NOT NULL,
      applied_at text NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT pk_data_migrations PRIMARY KEY (table_name, to_version)
    )
  `.execute(db,);
}

function readRows(sqlite: Database,): DataMigrationRow[] {
  return sqlite
    .query(
      "SELECT table_name, from_version, to_version, description, applied_at FROM data_migrations ORDER BY table_name, from_version, to_version",
    )
    .all() as DataMigrationRow[];
}

function pkColumns(sqlite: Database,): Array<{ name: string; pk: number }> {
  return (sqlite.query("PRAGMA table_info(data_migrations)",).all() as Array<{ name: string; pk: number }>)
    .filter((column,) => column.pk > 0)
    .toSorted((a, b,) => a.pk - b.pk)
    .map((column,) => ({ name: column.name, pk: column.pk, }));
}

describe("041_data_migrations_pk_from_version", () => {
  let db: Kysely<unknown>;
  let sqlite: Database;

  beforeEach(() => {
    ({ db, sqlite, } = createDb());
  },);

  afterEach(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("up() rebuild preserves existing rows exactly", async () => {
    await createOldShape(db,);

    sqlite.run(
      `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
       VALUES ('actors', 1, 2, 'actors v1->v2', '2026-01-01 00:00:00')`,
    );

    sqlite.run(
      `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
       VALUES ('worlds', 3, 5, 'worlds v3->v5', '2026-02-03 04:05:06')`,
    );

    const before = readRows(sqlite,);
    expect(before,).toHaveLength(2,);

    await up(db,);

    const after = readRows(sqlite,);
    expect(after,).toHaveLength(2,);
    expect(after,).toEqual([
      {
        table_name: "actors",
        from_version: 1,
        to_version: 2,
        description: "actors v1->v2",
        applied_at: "2026-01-01 00:00:00",
      },
      {
        table_name: "worlds",
        from_version: 3,
        to_version: 5,
        description: "worlds v3->v5",
        applied_at: "2026-02-03 04:05:06",
      },
    ],);

    // Widened PK is (table_name, from_version, to_version).
    expect(pkColumns(sqlite,),).toEqual([
      { name: "table_name", pk: 1, },
      { name: "from_version", pk: 2, },
      { name: "to_version", pk: 3, },
    ],);
  });

  test("up() allows same target from different source but rejects duplicate triple", async () => {
    await createOldShape(db,);
    await up(db,);

    // Same (table_name, to_version) reached from different from_version: allowed now.
    sqlite.run(
      `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
       VALUES ('actors', 10, 20, 'actors 10->20', '2026-03-01 00:00:00')`,
    );

    sqlite.run(
      `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
       VALUES ('actors', 11, 20, 'actors 11->20', '2026-03-02 00:00:00')`,
    );

    const rows = readRows(sqlite,).filter((row,) => row.table_name === "actors" && row.to_version === 20);
    expect(rows,).toEqual([
      {
        table_name: "actors",
        from_version: 10,
        to_version: 20,
        description: "actors 10->20",
        applied_at: "2026-03-01 00:00:00",
      },
      {
        table_name: "actors",
        from_version: 11,
        to_version: 20,
        description: "actors 11->20",
        applied_at: "2026-03-02 00:00:00",
      },
    ],);

    // Duplicate full triple is rejected by the widened PK.
    expect(() =>
      sqlite.run(
        `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
         VALUES ('actors', 10, 20, 'duplicate', '2026-03-03 00:00:00')`,
      )
    ).toThrow(/UNIQUE constraint failed|PRIMARY KEY constraint failed/,);
  });

  test("down() collapses to old key keeping earliest from_version/applied_at", async () => {
    await createOldShape(db,);
    await up(db,);

    // Two rows share (table_name,to_version) but differ in from_version.
    // MIN(from_version) and MIN(applied_at) both point at the same row, so the
    // grouped bare `description` is deterministic (SQLite keeps bare columns
    // from a row that satisfies a min()/max() aggregate).
    sqlite.run(
      `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
       VALUES ('actors', 2, 5, 'later source', '2026-05-02 00:00:00')`,
    );

    sqlite.run(
      `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
       VALUES ('actors', 1, 5, 'earliest source', '2026-05-01 00:00:00')`,
    );

    // Unrelated row must survive collapse untouched.
    sqlite.run(
      `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
       VALUES ('worlds', 7, 8, 'worlds untouched', '2026-06-01 00:00:00')`,
    );

    await down(db,);

    const rows = readRows(sqlite,);
    expect(rows,).toEqual([
      {
        table_name: "actors",
        from_version: 1,
        to_version: 5,
        description: "earliest source",
        applied_at: "2026-05-01 00:00:00",
      },
      {
        table_name: "worlds",
        from_version: 7,
        to_version: 8,
        description: "worlds untouched",
        applied_at: "2026-06-01 00:00:00",
      },
    ],);

    // Old PK restored: (table_name, to_version).
    expect(pkColumns(sqlite,),).toEqual([
      { name: "table_name", pk: 1, },
      { name: "to_version", pk: 2, },
    ],);

    // Old-shape constraint is active again.
    expect(() =>
      sqlite.run(
        `INSERT INTO data_migrations (table_name, from_version, to_version, description, applied_at)
         VALUES ('actors', 9, 5, 'blocked by old pk', '2026-07-01 00:00:00')`,
      )
    ).toThrow(/UNIQUE constraint failed|PRIMARY KEY constraint failed/,);
  });
});
