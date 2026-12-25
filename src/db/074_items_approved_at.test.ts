// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 074_items_approved_at — schema oracle + down/up round-trip.
 *
 * Pre-existing rows must stay LIVE: the backfill stamps approved_at on every
 * row so nothing authored before 074 silently leaves the world economy.
 * Rows inserted AFTER the migration by raw inserts stay NULL — creation
 * paths own the flag (createDefinition writes live unless approved:false).
 */
import { describe, expect, test, } from "bun:test";
import { type Kysely, sql, } from "kysely";

import { createTestDb, } from "../test-utils/create-test-db";
import { insertItems, insertUsers, insertWorlds, } from "../test-utils/insert-helpers";

describe("074_items_approved_at", () => {
  test("approved_at column exists and is nullable", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const cols = (await sql<{ name: string }>`SELECT name FROM pragma_table_info('items')`.execute(db,)).rows;
      expect(cols.map((c,) => c.name),).toContain("approved_at",);
      const info = sqlite.query("PRAGMA table_info(items)",).all() as { name: string; notnull: number }[];
      expect(info.find((c,) => c.name === "approved_at")!.notnull,).toBe(0,);
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });

  test("down/up round-trip backfills pre-existing rows as live", async () => {
    const { db, } = await createTestDb();
    try {
      const userId = await insertUsers(db, `appr-${crypto.randomUUID()}`, "Approver",);
      await insertWorlds(db, userId, "Approval World", { id: "appr-world", },);
      await insertItems(db, "appr-world", "Preexisting Sword", "weapon",);

      const migration = await import("./migrations/074_items_approved_at");
      await migration.down(db as unknown as Kysely<unknown>,);
      const names = (await sql<{ name: string }>`SELECT name FROM pragma_table_info('items')`.execute(db,)).rows
        .map((c,) => c.name);

      expect(names,).not.toContain("approved_at",);

      await migration.up(db as unknown as Kysely<unknown>,);
      const row = await db.selectFrom("items",).select("approved_at",).executeTakeFirstOrThrow();
      expect(row.approved_at,).not.toBeNull();
    } finally {
      await db.destroy();
    }
  });

  test("a raw insert after the migration stays NULL (creation paths own the flag)", async () => {
    const { db, } = await createTestDb();
    try {
      const userId = await insertUsers(db, `raw-${crypto.randomUUID()}`, "Raw",);
      await insertWorlds(db, userId, "Raw World", { id: "raw-world", },);
      await insertItems(db, "raw-world", "Raw Axe", "weapon",);
      const row = await db.selectFrom("items",).select("approved_at",).executeTakeFirstOrThrow();
      expect(row.approved_at,).toBeNull();
    } finally {
      await db.destroy();
    }
  });
});
