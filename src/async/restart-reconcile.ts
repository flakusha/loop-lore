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
 *
 * Operator scope (`ownerSlug`): the same sweep against ONE retired or renamed
 * instance — only rows carrying exactly that slug are selected, never
 * ownerless ones. `mode: "preview"` selects through the same predicate and
 * only counts the rows.
 *
 * Journaled-job carve-out: the video request mirror uses the video job id as
 * the request id, and a journaled job that the `interrupted-jobs` sweep kept
 * alive is a PARKED job that will resume — so its still-in-flight
 * `request_results` row must stay `pending`. The WHERE clause therefore also
 * requires NOT EXISTS a `background_jobs` row of the same id. This ordering
 * is a registry contract: `interrupted-jobs` runs before `request-results`
 * (it deletes the rows of jobs it failed, so only live jobs remain mirrored).
 */
import { type Kysely, sql, } from "kysely";
import {
  type BootOwnerScope,
  type ExactOwnerScope,
  ownerSlugExpression,
  type SweepMode,
} from "../db/owner-slug-scope";
import type { DB, } from "../db/schema";

/** Failure reason recorded on requests orphaned by a process restart. */
export const RESTART_INTERRUPTED_REASON = "restart_interrupted";

/** Outcome of one startup reconciliation pass. */
export interface RequestReconcileSummary {
  /** Rows transitioned `pending` / `in_progress` → `failed` (`restart_interrupted`). */
  interrupted: number;
}

/** Clock and mode knobs shared by both owner scopes. */
export interface RequestSweepKnobs {
  /** Clock used to stamp `completed_at`; defaults to `new Date()`. */
  readonly now?: () => Date;
  /** `preview` only counts the rows a pass would fail; default `apply`. */
  readonly mode?: SweepMode;
}

/**
 * Options for {@link reconcileInterruptedRequests}: boot scope (own +
 * ownerless rows) or exact operator scope (`ownerSlug`), plus the knobs.
 */
export type ReconcileInterruptedRequestsOptions = (BootOwnerScope | ExactOwnerScope) & RequestSweepKnobs;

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
  if (options.mode === "preview") {
    const rows = await database
      .selectFrom("request_results",)
      .select("id",)
      .where("status", "in", ["pending", "in_progress",],)
      .where((eb,) =>
        eb.not(
          eb.exists(
            database.selectFrom("background_jobs",).select("id",)
              .whereRef("background_jobs.id", "=", sql.ref("request_results.id",),),
          ),
        )
      )
      .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), options,))
      .execute();

    return { interrupted: rows.length, };
  }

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
    .where((eb,) =>
      eb.not(
        eb.exists(
          database.selectFrom("background_jobs",).select("id",)
            .whereRef("background_jobs.id", "=", sql.ref("request_results.id",),),
        ),
      )
    )
    .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), options,))
    .executeTakeFirst();

  // bun:sqlite under the installed Kysely reports the affected-row count in
  // `numUpdatedRows` (bigint).
  const raw = result.numUpdatedRows ?? 0n;

  return { interrupted: Number(raw,), };
}
