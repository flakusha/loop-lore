// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Audit-log retention purge: deletes log_entries rows older than 365 days.
 *
 * The audit routes read from log_entries (src/routes/admin/audit.ts), the
 * same table runLogRetentionCleanup already purges on the configurable
 * log_retention_days window (default 90d, src/cron/jobs.ts). This module is
 * the fixed 365-day audit window from TASK-admin-audit-log-export-and-
 * retention-purge; it delegates the chunked delete so batching/failure
 * semantics stay in one place.
 *
 * Cron wiring intentionally deferred: the daily `logs.retention` job
 * (src/cron/jobs.ts:67-76) calls runLogRetentionCleanup with no window
 * override, resolving `log_retention_days` (default 90d,
 * src/logger/retention.ts:19,31-49), whose cutoff (retention.ts:59,68)
 * subsumes >365d rows at any window <=365d. A separate 365d job would only
 * take effect when an operator sets >365d, silently overriding that longer
 * window — a design choice, not a trivial wiring addition. This entry
 * point stays for explicit/manual purge until that choice is made.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { runLogRetentionCleanup, } from "./retention";

/** Fixed audit retention window in days. */
export const AUDIT_RETENTION_DAYS = 365;

/**
 * Run one audit retention purge pass.
 * @param db
 * @param opts - Overrides for tests (clock, window).
 * @returns Rows deleted across all chunks.
 */
export async function runAuditRetentionPurge(
  db: Kysely<DB>,
  opts: { now?: Date; retentionDays?: number } = {},
): Promise<{ deleted: number }> {
  return runLogRetentionCleanup(db, {
    now: opts.now,
    retentionDays: opts.retentionDays ?? AUDIT_RETENTION_DAYS,
  },);
}
