// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Startup reconciliation for emotion-avatar generation jobs.
 *
 * A crash or restart mid-generation leaves `running` rows in
 * `generation_jobs` that no live process owns. Interrupted jobs are
 * TERMINAL, never resumed: at boot every still-`running` emotion-avatar row
 * is marked `failed` with the explicit `restart_interrupted` reason (stored
 * in the existing `error_message` column — no schema change), while the
 * per-slot results already committed to the row are preserved untouched.
 * The in-memory job store is then rebuilt as a cache from the durable rows,
 * so job list/status (and the SSE stream, which closes immediately on a
 * terminal job) reflect reconciled state instead of hanging on a zombie.
 *
 * The sweep is instance-scoped: `generation_jobs.owner_slug` records the
 * instance that started the batch, and the booting instance fails only its
 * own rows plus ownerless rows (written before owner scoping, or by a
 * process without a stable identity — those were swept globally before).
 * A sibling instance's in-flight rows are live work there and are never touched.
 *
 * Operator scope (`ownerSlug`): the same sweep against ONE retired or renamed
 * instance — only rows carrying exactly that slug are selected, never
 * ownerless ones. `mode: "preview"` selects through the same predicate,
 * only counts the rows, and rebuilds nothing.
 *
 * Provider-completion verdict (TASK-validate-interrupted-work-against-
 * provider-completion-before): NOT observable — generation is a synchronous
 * per-slot provider await and `generation_jobs` keeps no provider handle,
 * so interrupted jobs are failed without asking the provider.
 */
import type { Kysely, } from "kysely";
import {
  type BootOwnerScope,
  type ExactOwnerScope,
  ownerSlugExpression,
  type SweepMode,
} from "../../../db/owner-slug-scope";
import type { DB, } from "../../../db/schema";
import { getLogger, } from "../../../logger";
import { EMOTION_AVATAR_JOB_KIND, listEmotionAvatarJobRecords, } from "./job-records";
import { rebuildJobCache, } from "./job-store";

/** Failure reason recorded on jobs orphaned by a process restart. */
export const RESTART_INTERRUPTED_REASON = "restart_interrupted";

/** Outcome of one startup reconciliation pass. */
export interface ReconcileSummary {
  /** Rows transitioned `running` → `failed` (`restart_interrupted`). */
  interrupted: number;
  /** Durable rows loaded into the in-memory cache. */
  cached: number;
}

/**
 * Options for {@link reconcileInterruptedJobs}: boot scope (own +
 * ownerless rows) or exact operator scope (`ownerSlug`). `mode: "preview"`
 * only counts the rows a pass would fail.
 */
export type ReconcileInterruptedJobsOptions = (BootOwnerScope | ExactOwnerScope) & {
  readonly mode?: SweepMode;
};

/**
 * Sweep orphaned emotion-avatar jobs and rebuild the in-memory cache.
 *
 * Scope is the emotion-avatar job kind only — other `generation_jobs`
 * writers own their own reconciliation. Only `running` rows are swept:
 * records are inserted directly as `running` at batch start, so no durable
 * row can legitimately sit in `pending`.
 * @param database
 * @param options Instance-scoping for the sweep.
 * @returns Counts of interrupted rows and cached rows.
 * @throws Propagates database failures — boot must not continue on a dead DB.
 */
export async function reconcileInterruptedJobs(
  database: Kysely<DB>,
  options: ReconcileInterruptedJobsOptions = {},
): Promise<ReconcileSummary> {
  if (options.mode === "preview") {
    const rows = await database
      .selectFrom("generation_jobs",)
      .select("id",)
      .where("kind", "=", EMOTION_AVATAR_JOB_KIND,)
      .where("status", "=", "running",)
      .where("error_message", "is", null,)
      .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), options,))
      .execute();

    return { interrupted: rows.length, cached: 0, };
  }

  const now = new Date().toISOString();
  const updateResult = await database
    .updateTable("generation_jobs",)
    .set({
      status: "failed",
      error_message: RESTART_INTERRUPTED_REASON,
      completed_at: now,
      updated_at: now,
    },)
    .where("kind", "=", EMOTION_AVATAR_JOB_KIND,)
    .where("status", "=", "running",)
    .where("error_message", "is", null,)
    .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), options,))
    .executeTakeFirst();

  const countSource = updateResult as unknown as {
    numUpdatedOrDeletedRows?: number | bigint;
    numUpdatedRows?: number | bigint;
  };

  // Kysely renames the affected-row field across versions/driver results:
  // pre-0.28 sqlite exposes `numUpdatedRows`; the unified `UpdateResult`
  // exposes `numUpdatedOrDeletedRows` (bigint under bun:sqlite). Accept
  // either so the sweep never silently reports zero.
  const rawCount = countSource.numUpdatedOrDeletedRows ?? countSource.numUpdatedRows ?? 0n;
  const interrupted = Number(rawCount,);
  if (!Number.isSafeInteger(interrupted,)) {
    throw new Error(`unsafe interrupted-job count: ${String(rawCount,)}`,);
  }

  const records = await listEmotionAvatarJobRecords(database,);
  rebuildJobCache(records,);

  if (interrupted > 0) {
    getLogger().info("reconciled interrupted emotion-avatar jobs at startup", {
      module: "emotion-avatar-service",
      interrupted,
    },);
  }

  return { interrupted, cached: records.length, };
}
