// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Operator sweep of in-flight rows left by a retired or renamed instance.
 *
 * The boot sweeps (`createBootReconcilers`) fail only the booting instance's
 * own rows plus ownerless rows, so an instance whose slug changed or that
 * never boots again leaves its rows in flight for good. There is no instance
 * liveness registry, so nothing is failed automatically: this module runs the
 * SAME sweeps, with the same terminal writes, scoped to ONE owner slug the
 * operator names, and only on request.
 *
 * Guarantees:
 * - exact scope — only rows with `owner_slug = target` are touched; ownerless
 *   rows (possibly live work of a slug-less instance) and every other slug
 *   are left alone (`ExactOwnerScope`);
 * - dry-run by default — a preview selects through the very predicates the
 *   applied run writes through, so its counts cannot drift from the writes;
 * - the calling instance's own live slug is refused (it is not retired);
 * - an applied run writes one audit row (`log_entries`) naming actor, target
 *   and per-store counts;
 * - idempotent — a second applied run finds no in-flight row and changes nothing.
 */
import type { Kysely, } from "kysely";
import { reconcileInterruptedRequests, } from "../async/restart-reconcile";
import { reconcileInterruptedJobs, } from "../characters/services/emotion-avatar-service/restart-reconcile";
import { logEntryEnvelope, } from "../db/log-entries";
import type { DB, } from "../db/schema";
import { reconcileInterruptedAttempts, } from "../generation/cancellation-tracker/restart-reconcile";
import { reconcileInterruptedFragments, } from "../generation/ivss/restart-reconcile";
import { listInterruptedTurns, recoverInterruptedTurns, } from "../integrations/harness/queue-store";
import type { Logger, } from "../logger";
import type { BackgroundJobKind, } from "../services/job-journal";
import {
  type JournaledReconcileSummary,
  listJournaledJobs,
  reconcileJournaledJobs,
  type RestoreJournaledJob,
  type RestoreOutcome,
} from "../services/job-journal-recovery";
import { jsonStringifyOr, } from "../utils";

/** Longest owner slug an operator may name (sanitized slugs are path segments). */
export const OWNER_SLUG_MAX_LENGTH = 128;

/** Audit `action` of an applied operator sweep. */
export const OWNER_SWEEP_AUDIT_ACTION = "sweep-owner";

/** Audit `module` of an applied operator sweep. */
const AUDIT_MODULE = "admin-owner-sweep";

/** Per-store rows an operator sweep would fail (preview) or failed (apply). */
export interface OwnerSweepCounts {
  readonly generation_attempts: number;
  readonly request_results: number;
  readonly scenario_fragments: number;
  /** Emotion-avatar `generation_jobs`. */
  readonly generation_jobs: number;
  readonly background_jobs: number;
  readonly harness_queue_turns: number;
}

/** `OwnerSweepCounts` while it is being filled in by an applied run. */
type MutableOwnerSweepCounts = { -readonly [K in keyof OwnerSweepCounts]: number };

/** A preview only counts; an applied run is always explicit and names its actor. */
export type OwnerSweepMode =
  | { readonly mode: "preview" }
  | { readonly mode: "apply"; readonly actor: string };

/** Why an operator sweep did not run. */
export type OwnerSweepRejection = "invalid_slug" | "own_slug";

/** Result of one operator sweep request. */
export type OwnerSweepOutcome =
  | { readonly ok: true; readonly applied: boolean; readonly counts: OwnerSweepCounts }
  | { readonly ok: false; readonly rejection: OwnerSweepRejection };

/** Inputs of {@link runOwnerSweep}. */
export interface OwnerSweepOptions {
  readonly database: Kysely<DB>;
  readonly logger: Logger;
  /** The retired or renamed instance's slug. */
  readonly targetSlug: string;
  /** The calling instance's live slug (`resolveInstanceSlugOrNull()`). */
  readonly selfSlug: string | null;
  readonly mode: OwnerSweepMode;
}

/**
 * Validate an operator-supplied owner slug: a stored slug is always a
 * sanitized single path segment, so anything else cannot name an instance.
 * @param slug - raw operator input
 * @returns true when the slug can match stored `owner_slug` values
 */
export function isValidOwnerSlug(slug: string,): boolean {
  return slug !== "" && slug.length <= OWNER_SLUG_MAX_LENGTH && slug !== "." && slug !== ".." &&
    /^[A-Za-z0-9._-]+$/.test(slug,);
}

/**
 * Write the audit row of an applied operator sweep.
 * @param options - database, actor, target slug and per-store counts
 * @throws Propagates database failures — an applied sweep without an audit row is an error.
 */
export async function writeOwnerSweepAudit(options: {
  readonly database: Kysely<DB>;
  readonly actor: string;
  readonly targetSlug: string;
  readonly counts: OwnerSweepCounts;
},): Promise<void> {
  await options.database
    .insertInto("log_entries",)
    .values({
      ...logEntryEnvelope(6,), // 6 = INFO
      message: `Operator sweep failed in-flight rows of retired instance "${options.targetSlug}"`,
      module: AUDIT_MODULE,
      user_id: options.actor,
      meta: jsonStringifyOr({ targetSlug: options.targetSlug, counts: options.counts, },),
      event_type: "admin",
      entity_type: "instance",
      entity_id: options.targetSlug,
      action: OWNER_SWEEP_AUDIT_ACTION,
    },)
    .execute();
}

/**
 * Run the operator sweep for one owner slug.
 * @param options - database, logger, target slug, the caller's own slug and the mode
 * @returns per-store counts, or the reason the request was refused
 * @throws Propagates storage failures (including an audit write) — nothing is half-applied silently.
 */
export async function runOwnerSweep(options: OwnerSweepOptions,): Promise<OwnerSweepOutcome> {
  const { database, logger, targetSlug, mode, } = options;
  if (!isValidOwnerSlug(targetSlug,)) {
    return { ok: false, rejection: "invalid_slug", };
  }

  if (targetSlug === options.selfSlug) {
    return { ok: false, rejection: "own_slug", };
  }

  const scope = { ownerSlug: targetSlug, };
  const preview = mode.mode === "preview";

  if (preview) {
    return {
      ok: true,
      applied: false,
      counts: {
        generation_attempts:
          (await reconcileInterruptedAttempts(database, { ...scope, mode: "preview", },)).interrupted,
        request_results: (await reconcileInterruptedRequests(database, { ...scope, mode: "preview", },)).interrupted,
        scenario_fragments:
          (await reconcileInterruptedFragments(database, { ...scope, mode: "preview", provider: null, },)).interrupted,
        generation_jobs: (await reconcileInterruptedJobs(database, { ...scope, mode: "preview", },)).interrupted,
        background_jobs: (await listJournaledJobs(database, scope,)).length,
        harness_queue_turns: (await listInterruptedTurns(database, { instanceSlug: targetSlug, },)).length,
      },
    };
  }

  // Same order as the boot registry: journaled jobs release their rows before
  // the request sweep reads the `background_jobs` mirror. One transaction: a
  // failure leaves no partial mutation, and success always carries its audit
  // row.
  const counts: MutableOwnerSweepCounts = await database.transaction().execute(async (trx,) => {
    const swept: MutableOwnerSweepCounts = {
      generation_attempts: 0,
      request_results: 0,
      scenario_fragments: 0,
      generation_jobs: (await reconcileInterruptedJobs(trx, scope,)).interrupted,
      background_jobs: 0,
      harness_queue_turns: 0,
    };

    swept.generation_attempts = (await reconcileInterruptedAttempts(trx, scope,)).interrupted;
    swept.background_jobs = await failJournaledJobs({ database: trx, logger, ownerSlug: targetSlug, },);
    swept.request_results = (await reconcileInterruptedRequests(trx, scope,)).interrupted;
    swept.scenario_fragments = (await reconcileInterruptedFragments(trx, { ...scope, provider: null, },)).interrupted;

    swept.harness_queue_turns = await recoverInterruptedTurns(trx, {
      now: new Date().toISOString(),
      instanceSlug: targetSlug,
    },);

    await writeOwnerSweepAudit({ database: trx, actor: mode.actor, targetSlug, counts: swept, },);
    return swept;
  },);

  logger.info("operator swept in-flight rows of a retired instance", { targetSlug, ...counts, },);
  return { ok: true, applied: true, counts, };
}

/** Restore hooks of an operator sweep: no retired job is resumed here. */
const FAIL_EVERY_KIND: Record<BackgroundJobKind, RestoreJournaledJob> = {
  video: failRetiredJob,
  matting: failRetiredJob,
  builder_run: failRetiredJob,
  export_sse: failRetiredJob,
};

function failRetiredJob(): RestoreOutcome {
  return "interrupted";
}

/**
 * Release every journaled row of the scope as `interrupted`. A retired
 * instance's job has no live store to resume into here, so no restore hook
 * hands it back — the row is deleted exactly as the boot sweep deletes the
 * rows of the jobs it failed.
 * @throws Propagates storage failures.
 */
async function failJournaledJobs(options: {
  readonly database: Kysely<DB>;
  readonly logger: Logger;
  readonly ownerSlug: string;
},): Promise<number> {
  const summary: JournaledReconcileSummary = await reconcileJournaledJobs({
    ...options,
    restore: FAIL_EVERY_KIND,
  },);

  return summary.interrupted + summary.invalid;
}
