// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the 365-day audit retention purge (delegates the chunked
 * log_entries delete in retention.ts; window fixed at 365 days here).
 */
import { describe, expect, it, } from "bun:test";
import { createTestDb, } from "../test-utils/create-test-db";
import { AUDIT_RETENTION_DAYS, runAuditRetentionPurge, } from "./audit-retention";

const NOW = new Date("2026-01-01T00:00:00.000Z",);

describe("runAuditRetentionPurge", () => {
  it("defaults to a 365-day window", () => {
    expect(AUDIT_RETENTION_DAYS,).toBe(365,);
  });

  it("purges rows older than 365 days and keeps newer ones", async () => {
    const { db, sqlite, } = await createTestDb();
    const rows = [
      { id: "audit-ancient", created_at: "2024-01-01T00:00:00.000Z", },
      { id: "audit-mid", created_at: "2025-06-01T00:00:00.000Z", },
      { id: "audit-fresh", created_at: "2025-12-31T00:00:00.000Z", },
    ].map((r,) => ({
      ...r,
      message: "audit",
      timestamp: 1,
      time: "0001-01-01 00:00:00",
    }));

    await db.insertInto("log_entries",).values(rows,).execute();

    const { deleted, } = await runAuditRetentionPurge(db, { now: NOW, },);
    expect(deleted,).toBe(1,);

    const remaining = await db.selectFrom("log_entries",).select("id",).orderBy("id", "asc",).execute();
    expect(remaining.map((r,) => r.id),).toEqual(["audit-fresh", "audit-mid",],);
    sqlite.close();
  });
});
