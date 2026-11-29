// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boot reconciliation for journaled background jobs (`background_jobs`).
 *
 * Reads the durable rows a crashing process left behind — scoped to this
 * instance's rows plus ownerless rows, exactly like the other restart
 * sweeps — hands each parsed payload to its store's restore function, and
 * deletes the durable rows of every job that did NOT end `resumed`
 * (explicitly, in the same pass: a restored-but-then-failed job releases its
 * own row, but an `interrupted`/`invalid` row has no live store to release
 * it). A storage error propagates — boot must not continue on a dead store.
 *
 * Operator scope (`ownerSlug`): the same sweep against ONE retired or renamed
 * instance — only rows carrying exactly that slug are listed, never
 * ownerless ones.
 */
import type { Kysely, } from "kysely";
import { type BootOwnerScope, type ExactOwnerScope, ownerSlugExpression, } from "../db/owner-slug-scope";
import type { DB, } from "../db/schema";
import type { Logger, } from "../logger";
import { jsonParseOr, } from "../utils";
import { BACKGROUND_JOB_KINDS, type BackgroundJobKind, } from "./job-journal";

/** One durable row, with its payload parsed (undefined when unparseable). */
export interface JournaledJobRow {
  readonly id: string;
  readonly kind: string;
  readonly ownerId: string;
  readonly status: string;
  /** Parsed JSON payload; undefined when the column was not valid JSON. */
  readonly payload: unknown;
  readonly createdAt: string;
}

/** What a store's restore function decided to do with one row. */
export type RestoreOutcome = "resumed" | "interrupted" | "invalid";

/** Per-store restore hook, keyed by {@link BackgroundJobKind}. */
export type RestoreJournaledJob = (job: JournaledJobRow,) => RestoreOutcome | Promise<RestoreOutcome>;

/** Summary counts of one reconciliation pass. */
export interface JournaledReconcileSummary {
  /** Jobs handed back to a live store and kept in flight. */
  resumed: number;
  /** Jobs reappeared as failed / unrestoreable (their rows are deleted). */
  interrupted: number;
  /** Rows dropped as unusable (unknown kind, malformed payload, no hook). */
  invalid: number;
}

/** Store, logger and restore hooks of one journaled sweep. */
interface JournaledSweepInputs {
  readonly database: Kysely<DB>;
  readonly logger: Logger;
  /** Restore hooks by kind; a kind without a hook yields `invalid`. */
  readonly restore: Partial<Record<BackgroundJobKind, RestoreJournaledJob>>;
}

/**
 * Inputs for {@link reconcileJournaledJobs}: the store plus either the boot
 * scope (the booting instance's slug; a string scopes to own + ownerless
 * rows) or the exact operator scope (`ownerSlug`).
 */
export type ReconcileJournaledJobsOptions =
  | (JournaledSweepInputs & BootOwnerScope)
  | (JournaledSweepInputs & ExactOwnerScope);

/**
 * List the journaled rows a sweep may touch, oldest first. This IS the
 * sweep's predicate: `reconcileJournaledJobs` restores exactly these rows, and
 * an operator preview reports `length` so count and write cannot drift.
 * @param database - Kysely instance bound to `background_jobs`
 * @param options - boot scope (own + ownerless rows) or exact owner scope
 * @returns the sweepable rows, ordered by `created_at`
 * @throws Propagates database failures.
 */
export async function listJournaledJobs(
  database: Kysely<DB>,
  options: BootOwnerScope | { readonly ownerSlug: string },
): Promise<JournaledJobRow[]> {
  const rows = await database
    .selectFrom("background_jobs",)
    .selectAll()
    .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), options,))
    .orderBy("created_at",)
    .execute();

  return rows.map((row,) => ({
    id: row.id,
    kind: row.kind,
    ownerId: row.owner_id,
    status: row.status,
    payload: jsonParseOr<unknown>(row.payload, undefined,),
    createdAt: row.created_at,
  }));
}

/**
 * Sweep journaled background jobs: parse, restore per kind, then delete every
 * row that did not end `resumed`.
 * @param options - database, logger, instance slug and restore hooks
 * @returns counts per outcome
 * @throws Propagates database failures (including a restore hook's throw) —
 * boot must not continue on a dead store.
 */
export async function reconcileJournaledJobs(
  options: ReconcileJournaledJobsOptions,
): Promise<JournaledReconcileSummary> {
  const { database, logger, restore, } = options;
  const summary: JournaledReconcileSummary = { resumed: 0, interrupted: 0, invalid: 0, };
  const rows = await listJournaledJobs(database, options,);
  const releaseIds: string[] = [];

  for (const row of rows) {
    const outcome = (BACKGROUND_JOB_KINDS as readonly string[]).includes(row.kind,) && row.payload !== undefined
      ? await restore[row.kind as BackgroundJobKind]?.(row,) ?? "invalid"
      : "invalid";

    summary[outcome] += 1;
    if (outcome !== "resumed") {
      releaseIds.push(row.id,);
      if (outcome === "invalid") {
        logger.warn("restart recovery dropped an invalid journaled job row", {
          id: row.id,
          kind: row.kind,
        },);
      }
    }
  }

  if (releaseIds.length > 0) {
    await database
      .deleteFrom("background_jobs",)
      .where("id", "in", releaseIds,)
      .execute();
  }

  logger.debug("journaled job reconciliation complete", { ...summary, },);
  return summary;
}
