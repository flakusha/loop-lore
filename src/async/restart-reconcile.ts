// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Startup reconciliation for async request results orphaned by a restart.
 *
 * A crash or restart leaves `pending` / `in_progress` rows in
 * `request_results` that no live process owns: the async store is a pure
 * status recorder and deferred video jobs live only in an in-memory Map, so
 * nothing durable exists to resume an interrupted request. Interrupted
 * requests are TERMINAL, never requeued — at boot every still-`pending` /
 * `in_progress` row is moved to `failed` with the explicit
 * `restart_interrupted` reason and a `completed_at` stamp (which keeps the
 * rows evictable by the cron offload pass). A `failed` row never becomes an
 * idempotency replay entry and never blocks a retry of the same request.
 * The sweep is instance-scoped: `request_results.owner_slug` records the
 * instance that inserted the row, and the booting instance fails only its
 * own rows plus ownerless rows (written before owner scoping, or by a
 * process without a stable identity — those were swept globally before).
 * A sibling instance's in-flight rows are live work there and are never touched.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";

/** Failure reason recorded on requests orphaned by a process restart. */
export const RESTART_INTERRUPTED_REASON = "restart_interrupted";

/** Outcome of one startup reconciliation pass. */
export interface RequestReconcileSummary {
  /** Rows transitioned `pending` / `in_progress` → `failed` (`restart_interrupted`). */
  interrupted: number;
}

/** Optional injection points for {@link reconcileInterruptedRequests}. */
export interface ReconcileInterruptedRequestsOptions {
  /** Clock used to stamp `completed_at`; defaults to `new Date()`. */
  readonly now?: () => Date;
  /**
   * Booting instance's slug (`resolveInstanceSlugOrNull()`). A string fails
   * rows with this slug OR no owner; null/undefined fails ownerless rows only.
   */
  readonly instanceSlug?: string | null;
}

/**
 * Sweep request results interrupted by a restart into a terminal `failed` state.
 * @param database Kysely instance bound to the request-result store.
 * @param options Optional overrides (injectable clock).
 * @returns Counts of interrupted rows.
 * @throws Propagates database failures — boot must not continue on a dead store.
 */
export async function reconcileInterruptedRequests(
  database: Kysely<DB>,
  options: ReconcileInterruptedRequestsOptions = {},
): Promise<RequestReconcileSummary> {
  const clock = options.now ?? (() => new Date());
  const completedAt = clock().toISOString();
  const result = await database
    .updateTable("request_results",)
    .set({
      status: "failed",
      error: RESTART_INTERRUPTED_REASON,
      completed_at: completedAt,
    },)
    .where("status", "in", ["pending", "in_progress",],)
    .$if(options.instanceSlug != null, (qb,) =>
      qb.where((eb,) =>
        eb.or([
          eb("owner_slug", "=", options.instanceSlug ?? null,),
          eb("owner_slug", "is", null,),
        ],)
      ),)
    .$if(options.instanceSlug == null, (qb,) => qb.where("owner_slug", "is", null,),)
    .executeTakeFirst();

  // bun:sqlite under the installed Kysely reports the affected-row count in
  // `numUpdatedRows` (bigint).
  const raw = result.numUpdatedRows ?? 0n;

  return { interrupted: Number(raw,), };
}
