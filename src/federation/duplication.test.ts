// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for capacity-aware fan-out target selection: unknown/null
 * capacity stays eligible, while only a known finite capacity smaller than
 * the payload skips the target before any network attempt.
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import { upsertPeer, } from "./coordinator";
import { selectTargetsWithCapacity, } from "./duplication";

/** Run a body against a fresh in-memory database and tear it down. */
async function withDb(fn: (db: Kysely<DB>,) => Promise<void>,): Promise<void> {
  const { db, } = await createTestDb();
  try {
    await fn(db,);
  } finally {
    await db.destroy();
  }
}

describe("selectTargetsWithCapacity", () => {
  test("returns empty targets and skips without querying on no candidates", async () => {
    // A bare object proves the early return never touches the database handle.
    const database = {} as Kysely<DB>;
    expect(await selectTargetsWithCapacity(database, [], 1024,),).toEqual({ targets: [], skipped: [], },);
  });

  test("keeps candidates with unknown or null capacity", async () => {
    await withDb(async (db,) => {
      await upsertPeer(db, { origin: "https://null.example", state: "trusted", capacityBytes: null, },);
      const result = await selectTargetsWithCapacity(
        db,
        ["https://missing.example", "https://null.example",],
        10_000,
      );

      expect(result,).toEqual({
        targets: ["https://missing.example", "https://null.example",],
        skipped: [],
      },);
    },);
  });

  test("skips only targets whose known finite capacity is smaller than the payload", async () => {
    await withDb(async (db,) => {
      await upsertPeer(db, { origin: "https://small.example", state: "trusted", capacityBytes: 99, },);
      await upsertPeer(db, { origin: "https://equal.example", state: "trusted", capacityBytes: 100, },);
      await upsertPeer(db, { origin: "https://large.example", state: "trusted", capacityBytes: 101, },);
      const result = await selectTargetsWithCapacity(
        db,
        ["https://small.example", "https://equal.example", "https://large.example",],
        100,
      );

      expect(result,).toEqual({
        targets: ["https://equal.example", "https://large.example",],
        skipped: [{ origin: "https://small.example", reason: "known capacity 99 < payload 100", },],
      },);
    },);
  });
});
