// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Startup reconciliation for generation attempts orphaned by a process
 * restart. A crash leaves rows in `pending` / `processing` / `streaming`
 * that no live process owns; interrupted attempts are TERMINAL, never
 * resumed - at boot every such row is marked `failed` with the explicit
 * `restart_interrupted` reason (stored in the existing `error_message`
 * column - no schema change), while terminal rows are left untouched.
 * The sweep is instance-scoped: `generation_attempts.owner_slug` records the
 * instance that inserted the row, and the booting instance fails only its
 * own rows plus ownerless rows (written before owner scoping, or by a
 * process without a stable identity — those were swept globally before).
 * A sibling instance's in-flight rows are live work there and are never touched.
 */
import type { Kysely, } from "kysely";
import { GenerationStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";

/** Failure reason recorded on attempts orphaned by a process restart. */
export const RESTART_INTERRUPTED_REASON = "restart_interrupted";

/** Outcome of one startup reconciliation pass. */
export interface AttemptReconcileSummary {
  /** Rows moved out of `pending` / `processing` / `streaming` into `failed`. */
  interrupted: number;
}

/** Options for {@link reconcileInterruptedAttempts}. */
export interface ReconcileInterruptedAttemptsOptions {
  /** Clock seam for tests; defaults to the current time. */
  readonly now?: () => Date;
  /**
   * Booting instance's slug (`resolveInstanceSlugOrNull()`). A string fails
   * rows with this slug OR no owner; null/undefined fails ownerless rows only.
   */
  readonly instanceSlug?: string | null;
}

const IN_FLIGHT_STATUSES = [
  GenerationStatus.Pending,
  GenerationStatus.Processing,
  GenerationStatus.Streaming,
] as const;

/**
 * Fail generation attempts orphaned by a process restart.
 * @param database
 * @param options
 * @returns Count of interrupted rows.
 * @throws Propagates database failures - boot must not continue on a dead store.
 */
export async function reconcileInterruptedAttempts(
  database: Kysely<DB>,
  options: ReconcileInterruptedAttemptsOptions = {},
): Promise<AttemptReconcileSummary> {
  const now = (options.now ?? (() => new Date()))().toISOString();
  const result = await database
    .updateTable("generation_attempts",)
    .set({
      status: GenerationStatus.Failed,
      error_message: RESTART_INTERRUPTED_REASON,
      completed_at: now,
      updated_at: now,
    },)
    .where("status", "in", [...IN_FLIGHT_STATUSES,],)
    .$if(options.instanceSlug != null, (qb,) =>
      qb.where((eb,) =>
        eb.or([
          eb("owner_slug", "=", options.instanceSlug ?? null,),
          eb("owner_slug", "is", null,),
        ],)
      ),)
    .$if(options.instanceSlug == null, (qb,) => qb.where("owner_slug", "is", null,),)
    .executeTakeFirst();

  // The bun:sqlite dialect under the installed Kysely reports the
  // affected-row count in `numUpdatedRows`.
  return { interrupted: Number(result.numUpdatedRows ?? 0n,), };
}
