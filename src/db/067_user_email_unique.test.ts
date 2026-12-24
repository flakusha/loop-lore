// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 067_user_email_unique: pre-existing duplicate emails are deduped
 * deterministically (earliest row keeps the address, later rows NULLed)
 * and the partial unique index then rejects further duplicates while
 * still allowing unlimited NULL emails.
 */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, sql, } from "kysely";
import { createSqliteDialect, } from "./index";
import { getMigrationFiles, } from "./migrate";

describe("067_user_email_unique", () => {
  let raw: Database;
  let db: Kysely<unknown>;

  beforeEach(async () => {
    raw = new Database(":memory:",);
    db = new Kysely({ dialect: createSqliteDialect(raw,), },);
    for (const [name, migration,] of Object.entries(await getMigrationFiles(),)) {
      if (!name.startsWith("067_",)) {
        await migration.up(db,);
      }
    }

    const insert = (id: string, username: string, email: string | null,) =>
      sql`INSERT INTO users (id, username, display_name, email) VALUES (${id}, ${username}, ${username}, ${email})`
        .execute(db,);

    await insert("u-first", "first", "dup@example.com",);
    await insert("u-second", "second", "dup@example.com",);
    await insert("u-other", "other", "other@example.com",);
    await insert("u-null-a", "nulla", null,);
    await insert("u-null-b", "nullb", null,);
    const migrations = await getMigrationFiles();
    await migrations["067_user_email_unique"]?.up(db,);
  },);

  afterEach(async () => {
    await db.destroy();
    raw.close();
  },);

  test("earliest duplicate keeps the email, later rows are NULLed", async () => {
    const { rows, } = await sql<{ id: string; email: string | null }>`SELECT id, email FROM users ORDER BY rowid`
      .execute(db,);

    expect(rows,).toEqual([
      { id: "u-first", email: "dup@example.com", },
      { id: "u-second", email: null, },
      { id: "u-other", email: "other@example.com", },
      { id: "u-null-a", email: null, },
      { id: "u-null-b", email: null, },
    ],);
  });

  test("a new duplicate email is rejected", async () => {
    await expect(
      sql`INSERT INTO users (id, username, display_name, email) VALUES (${"u-third"}, ${"third"}, ${"Third"}, ${"dup@example.com"})`
        .execute(db,),
    ).rejects.toThrow(/UNIQUE/i,);
  });

  test("multiple NULL emails remain allowed", async () => {
    await sql`INSERT INTO users (id, username, display_name, email) VALUES (${"u-null-c"}, ${"nullc"}, ${"Null C"}, ${null})`
      .execute(db,);

    const { rows, } = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM users WHERE email IS NULL`.execute(db,);
    expect(rows[0]?.n,).toBe(4,);
  });
});
