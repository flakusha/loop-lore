/**
 * Data migration runner tests — atomicity and duplicate protection.
 *
 * applyDataMigration must apply check + transform + record in one
 * transaction: a failing transform leaves no record and no partial data,
 * and a second apply of the same migration is a no-op.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import type { DB, } from "../schema";
import { applyDataMigration, discoverMigrations, runDataMigrations, } from "./runner";
import type { DataMigration, } from "./types";

let db: Kysely<DB>;

beforeAll(async () => {
  createLogger({ level: "error", },);
  const testDb = await createTestDb();
  db = testDb.db;
},);

afterAll(async () => {
  await db.destroy();
},);

describe("applyDataMigration", () => {
  test("records an applied migration", async () => {
    const migration: DataMigration = {
      table: "actors",
      fromVersion: 99,
      toVersion: 100,
      description: "test record",
      up: async (tx,) => {
        await tx.updateTable("actors",).set({ row_version: 100, },).execute();
      },
    };

    const didApply = await applyDataMigration(db, migration,);
    expect(didApply,).toBe(true,);

    const row = await db
      .selectFrom("data_migrations",)
      .selectAll()
      .where("table_name", "=", "actors",)
      .where("to_version", "=", 100,)
      .executeTakeFirst();

    expect(row,).toBeDefined();
    expect(row?.from_version,).toBe(99,);
    expect(row?.table_name,).toBe("actors",);
    expect(row?.to_version,).toBe(100,);
    expect(row?.description,).toBe("test record",);
    expect(typeof row?.applied_at,).toBe("string",);
    expect(row?.applied_at.length ?? 0,).toBeGreaterThan(0,);
  });

  test("is a no-op when already applied", async () => {
    const migration: DataMigration = {
      table: "actors",
      fromVersion: 99,
      toVersion: 100,
      description: "test duplicate",
      up: async (tx,) => {
        await tx.updateTable("actors",).set({ row_version: 100, },).execute();
      },
    };

    const before = await db
      .selectFrom("data_migrations",)
      .selectAll()
      .where("table_name", "=", "actors",)
      .where("from_version", "=", 99,)
      .where("to_version", "=", 100,)
      .executeTakeFirst();

    expect(before,).toBeDefined();

    const didApply = await applyDataMigration(db, migration,);
    expect(didApply,).toBe(false,);

    // No duplicate row, and the original record was not mutated.
    const rows = await db
      .selectFrom("data_migrations",)
      .selectAll()
      .where("table_name", "=", "actors",)
      .where("from_version", "=", 99,)
      .where("to_version", "=", 100,)
      .execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]?.description,).toBe(before?.description,);
    expect(rows[0]?.applied_at,).toBe(before?.applied_at,);
    expect(rows[0]?.from_version,).toBe(before?.from_version,);
    expect(rows[0]?.to_version,).toBe(before?.to_version,);
  });

  test("treats a different from_version as a distinct migration", async () => {
    // Post-041 the PK is (table_name, from_version, to_version): two legs
    // to the same to_version coexist as separate rows.
    const first: DataMigration = {
      table: "actors",
      fromVersion: 400,
      toVersion: 401,
      description: "first leg",
      up: async (tx,) => {
        await tx.updateTable("actors",).set({ row_version: 401, },).execute();
      },
    };

    const second: DataMigration = {
      table: "actors",
      fromVersion: 450,
      toVersion: 401,
      description: "second leg",
      up: async (tx,) => {
        await tx.updateTable("actors",).set({ row_version: 401, },).execute();
      },
    };

    expect(await applyDataMigration(db, first,),).toBe(true,);

    // Same (table, to) but a different from: the recorded row must not shadow
    // the second migration — it applies as its own row.
    expect(await applyDataMigration(db, second,),).toBe(true,);
  });

  test("rolls back the transform and the record when up() throws", async () => {
    await db
      .insertInto("actors",)
      .values({ id: "actor-rollback", display_name: "Rollback Actor", },)
      .execute();

    const migration: DataMigration = {
      table: "actors",
      fromVersion: 199,
      toVersion: 200,
      description: "test atomicity",
      up: async (tx,) => {
        // Transform first (would persist if not rolled back)…
        await tx.updateTable("actors",).set({ row_version: 200, },).execute();
        // …then fail.
        throw new Error("boom",);
      },
    };

    await expect(applyDataMigration(db, migration,),).rejects.toThrow("boom",);

    // No record left behind — the migration stays unapplied and re-runnable.
    const row = await db
      .selectFrom("data_migrations",)
      .select("table_name",)
      .where("table_name", "=", "actors",)
      .where("to_version", "=", 200,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();

    // The domain transform rolled back too — no actor carries row_version 200.
    const mutated = await db
      .selectFrom("actors",)
      .select(["id", "row_version",],)
      .where("row_version", "=", 200,)
      .execute();

    expect(mutated,).toEqual([],);

    const actor = await db
      .selectFrom("actors",)
      .select("row_version",)
      .where("id", "=", "actor-rollback",)
      .executeTakeFirst();

    expect(actor?.row_version,).toBe(0,);
  });

  test("is re-runnable after a failure", async () => {
    let fail = true;
    const migration: DataMigration = {
      table: "actors",
      fromVersion: 199,
      toVersion: 200,
      description: "test retry",
      up: async (tx,) => {
        if (fail) { throw new Error("boom",); }
        await tx.updateTable("actors",).set({ row_version: 200, },).execute();
      },
    };

    await expect(applyDataMigration(db, migration,),).rejects.toThrow("boom",);
    fail = false;
    const didApply = await applyDataMigration(db, migration,);
    expect(didApply,).toBe(true,);

    const row = await db
      .selectFrom("data_migrations",)
      .selectAll()
      .where("table_name", "=", "actors",)
      .where("from_version", "=", 199,)
      .where("to_version", "=", 200,)
      .executeTakeFirst();

    expect(row,).toBeDefined();
    expect(row?.table_name,).toBe("actors",);
    expect(row?.from_version,).toBe(199,);
    expect(row?.to_version,).toBe(200,);
    expect(row?.description,).toBe("test retry",);
    expect(typeof row?.applied_at,).toBe("string",);
    expect(row?.applied_at.length ?? 0,).toBeGreaterThan(0,);
  });

  test("two migrations sharing toVersion from different fromVersion both run", async () => {
    const ran: number[] = [];
    const migrationA: DataMigration = {
      table: "actors",
      fromVersion: 500,
      toVersion: 501,
      description: "from 500",
      up: async () => {
        ran.push(500,);
      },
    };

    const migrationB: DataMigration = {
      table: "actors",
      fromVersion: 502,
      toVersion: 501,
      description: "from 502",
      up: async () => {
        ran.push(502,);
      },
    };

    expect(await applyDataMigration(db, migrationA,),).toBe(true,);
    // isApplied keys on (table, from_version, to_version); PK must allow both.
    expect(await applyDataMigration(db, migrationB,),).toBe(true,);
    expect(ran,).toEqual([500, 502,],);

    const rows = await db
      .selectFrom("data_migrations",)
      .select(["from_version", "to_version",],)
      .where("table_name", "=", "actors",)
      .where("to_version", "=", 501,)
      .orderBy("from_version", "asc",)
      .execute();

    expect(rows,).toEqual([
      { from_version: 500, to_version: 501, },
      { from_version: 502, to_version: 501, },
    ],);

    // Re-apply is idempotent for both.
    expect(await applyDataMigration(db, migrationA,),).toBe(false,);
    expect(await applyDataMigration(db, migrationB,),).toBe(false,);
  });
});

describe("runDataMigrations", () => {
  test("applies discovered migrations exactly once", async () => {
    await runDataMigrations(db, false,);
    await runDataMigrations(db, false,);

    const actorsRows = await db
      .selectFrom("data_migrations",)
      .selectAll()
      .where("table_name", "=", "actors",)
      .execute();

    // One row per (table, from_version, to_version) — no duplicates across double runs.
    const keys = new Set(actorsRows.map((r,) => `${r.from_version}:${r.to_version}`),);
    expect(keys.size,).toBe(actorsRows.length,);

    // Every written record carries its content back from the DB.
    for (const r of actorsRows) {
      expect(typeof r.from_version,).toBe("number",);
      expect(typeof r.to_version,).toBe("number",);
      expect(typeof r.description,).toBe("string",);
      expect(r.description.length,).toBeGreaterThan(0,);
      expect(typeof r.applied_at,).toBe("string",);
      expect(r.applied_at.length,).toBeGreaterThan(0,);
    }
  });
});

describe("discoverMigrations", () => {
  test("orders v10 after v2 numerically and skips files without a migration export", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync, } = await import("node:fs");
    const { join, } = await import("node:path");
    const { tmpdir, } = await import("node:os");

    const base = mkdtempSync(join(tmpdir(), "cv-discover-",),);
    try {
      const tableDir = join(base, "actors",);
      mkdirSync(tableDir, { recursive: true, },);
      const body = (to: number,) =>
        `export const migration = { table: "actors", fromVersion: ${
          to - 1
        }, toVersion: ${to}, description: "d${to}", up: async () => {} };`;

      // Deliberately written in the order localeCompare would mis-sort.
      writeFileSync(join(tableDir, "v10_second.ts",), body(10,),);
      writeFileSync(join(tableDir, "v2_first.ts",), body(2,),);
      // No `migration` export → must be skipped (with a warning), not crash.
      writeFileSync(join(tableDir, "v3_bad.ts",), "export const broken = true;",);

      const discovered = await discoverMigrations(base,);
      expect(discovered.map((m,) => m.toVersion),).toEqual([2, 10,],);
    } finally {
      rmSync(base, { recursive: true, force: true, },);
    }
  });

  test("skips filenames that do not match v<N>_description.ts", async () => {
    const base = mkdtempSync(join(tmpdir(), "dm-filenames-",),);
    try {
      const tableDir = join(base, "actors",);
      mkdirSync(tableDir, { recursive: true, },);
      const body =
        `export const migration = { table: "actors", fromVersion: 11, toVersion: 12, description: "valid", up: async () => {} };`;

      // Malformed names must be ignored even when they export a plausible migration.
      for (const name of ["vbad.ts", "v12.ts", "v12_name.js", "not_v12_name.ts",]) {
        writeFileSync(join(tableDir, name,), body,);
      }

      writeFileSync(join(tableDir, "v12_valid.ts",), body,);

      const discovered = await discoverMigrations(base,);
      expect(discovered.map((m,) => m.toVersion),).toEqual([12,],);
    } finally {
      rmSync(base, { recursive: true, force: true, },);
    }
  });
});
