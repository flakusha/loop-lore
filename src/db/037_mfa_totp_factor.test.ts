// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Final-schema behavior for 037_mfa_totp_factor: sealed-secret + last-step
 * columns on auth_factors, the auth_recovery_codes table, its partial
 * unique index keeping recovery codes single-use, and the down migration.
 */
import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";

import { insertAuthFactors, insertUsers, } from "../test-utils/insert-helpers";
import { FactorKind, } from "./enums";
import { createSqliteDialect, } from "./index";
import { getMigrationFiles, } from "./migrate";
import type { DB, } from "./schema";

/** Apply every migration before 037, so the staged 037 up/down runs against pre-037 data. */
async function applyBefore037(database: Kysely<unknown>,): Promise<void> {
  const files = await getMigrationFiles();
  for (const [name, migration,] of Object.entries(files,)) {
    if (name >= "037_mfa_totp_factor") { break; }
    await migration.up(database,);
  }
}

/** The 037 migration module itself. */
async function load037(): Promise<
  { up: (db: Kysely<unknown>,) => Promise<void>; down: (db: Kysely<unknown>,) => Promise<void> }
> {
  const files = await getMigrationFiles();
  const migration = files["037_mfa_totp_factor"];
  if (!migration) { throw new Error("037 migration not registered",); }
  return migration as { up: (db: Kysely<unknown>,) => Promise<void>; down: (db: Kysely<unknown>,) => Promise<void> };
}

describe("037_mfa_totp_factor", () => {
  let sqlite: Database | undefined;
  let db: Kysely<unknown> | undefined;

  afterEach(async () => {
    await db?.destroy();
    sqlite?.close();
    db = undefined;
    sqlite = undefined;
  },);

  /** Fresh in-memory database migrated through 036 only. */
  async function stagedDb(): Promise<{ database: Kysely<unknown>; conn: Database }> {
    sqlite = new Database(":memory:",);
    db = new Kysely({ dialect: createSqliteDialect(sqlite,), },);
    await applyBefore037(db,);
    return { database: db, conn: sqlite, };
  }

  test("up adds the totp columns and the recovery-code table", async () => {
    const { database, conn, } = await stagedDb();
    const before = conn.query("PRAGMA table_info(auth_factors)",).all() as Array<{ name: string }>;
    expect(before.map((c,) => c.name),).not.toContain("totp_secret_encrypted",);

    const migration = await load037();
    await migration.up(database,);

    const after = conn.query("PRAGMA table_info(auth_factors)",).all() as Array<{ name: string }>;
    expect(after.map((c,) => c.name),).toEqual(expect.arrayContaining([
      "totp_secret_encrypted",
      "totp_last_step",
    ],),);

    const recoveryInfo = conn.query("PRAGMA table_info(auth_recovery_codes)",).all() as Array<{ name: string }>;
    expect(recoveryInfo.map((c,) => c.name),).toEqual([
      "id",
      "user_id",
      "factor_id",
      "code_hash",
      "created_at",
      "used_at",
    ],);
  });

  test("partial unique index keeps an open recovery code single-use", async () => {
    const { database, } = await stagedDb();
    const migration = await load037();
    await migration.up(database,);

    const typed = database as Kysely<DB>;
    const userId = await insertUsers(typed, "totp037-user", "TOTP 037",);
    const factorId = await insertAuthFactors(typed, userId, FactorKind.Totp, 1_700_000_000_000, {
      totp_secret_encrypted: "sealed-secret",
      totp_last_step: null,
    },);

    const insertCode = (id: string, usedAt: number | null,): Promise<unknown> =>
      typed
        .insertInto("auth_recovery_codes",)
        .values({
          id,
          user_id: userId,
          factor_id: factorId,
          code_hash: "hash-1",
          created_at: 1_700_000_000_000,
          used_at: usedAt,
        },)
        .execute();

    await insertCode("rc-1", null,);
    // A second OPEN row with the same hash violates the partial unique index.
    await expect(insertCode("rc-2", null,),).rejects.toThrow();
    // Once spent, the same hash may be minted again (e.g. a rotated set).
    await typed.updateTable("auth_recovery_codes",).set({ used_at: 1_700_000_001_000, },).where("id", "=", "rc-1",)
      .execute();

    await insertCode("rc-3", null,);

    const rows = await typed.selectFrom("auth_recovery_codes",)
      .select(["id", "user_id", "factor_id", "code_hash", "used_at",],)
      .orderBy("id",)
      .execute();

    expect(rows.map((row,) => row.id),).toEqual(["rc-1", "rc-3",],);
    expect(rows[0]?.used_at,).toBe(1_700_000_001_000,);
    expect(rows[1]?.used_at,).toBeNull();
    for (const row of rows) {
      expect(row.user_id,).toBe(userId,);
      expect(row.factor_id,).toBe(factorId,);
      expect(row.code_hash,).toBe("hash-1",);
    }
  });

  test("down drops the recovery table and the totp columns", async () => {
    const { database, conn, } = await stagedDb();
    const migration = await load037();
    await migration.up(database,);
    await migration.down(database,);

    const tables = conn.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'auth_recovery_codes'",
    ).all();

    expect(tables,).toHaveLength(0,);

    const info = conn.query("PRAGMA table_info(auth_factors)",).all() as Array<{ name: string }>;
    expect(info.map((c,) => c.name),).not.toContain("totp_secret_encrypted",);
    expect(info.map((c,) => c.name),).not.toContain("totp_last_step",);
  });
});
