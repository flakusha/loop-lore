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
 *
 * Operator scope (`ownerSlug`): the same sweep against ONE retired or renamed
 * instance — only rows carrying exactly that slug are selected, never
 * ownerless ones. `mode: "preview"` selects through the same predicate and
 * only counts the rows.
 */
import type { Kysely, } from "kysely";
import { GenerationStatus, } from "../../db/enums";
import {
  type BootOwnerScope,
  type ExactOwnerScope,
  ownerSlugExpression,
  type SweepMode,
} from "../../db/owner-slug-scope";
import type { DB, } from "../../db/schema";

/** Failure reason recorded on attempts orphaned by a process restart. */
export const RESTART_INTERRUPTED_REASON = "restart_interrupted";

/** Outcome of one startup reconciliation pass. */
export interface AttemptReconcileSummary {
  /** Rows moved out of `pending` / `processing` / `streaming` into `failed`. */
  interrupted: number;
}

/** Clock and mode knobs shared by both owner scopes. */
export interface AttemptSweepKnobs {
  /** Clock seam for tests; defaults to the current time. */
  readonly now?: () => Date;
  /** `preview` only counts the rows a pass would fail; default `apply`. */
  readonly mode?: SweepMode;
}

/**
 * Options for {@link reconcileInterruptedAttempts}: boot scope (own +
 * ownerless rows) or exact operator scope (`ownerSlug`), plus the knobs.
 */
export type ReconcileInterruptedAttemptsOptions = (BootOwnerScope | ExactOwnerScope) & AttemptSweepKnobs;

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
  if (options.mode === "preview") {
    const rows = await database
      .selectFrom("generation_attempts",)
      .select("id",)
      .where("status", "in", [...IN_FLIGHT_STATUSES,],)
      .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), options,))
      .execute();

    return { interrupted: rows.length, };
  }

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
    .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), options,))
    .executeTakeFirst();

  // The bun:sqlite dialect under the installed Kysely reports the
  // affected-row count in `numUpdatedRows`.
  return { interrupted: Number(result.numUpdatedRows ?? 0n,), };
}
