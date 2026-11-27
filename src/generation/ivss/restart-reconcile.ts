// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Startup reconciliation for IVSS scenario fragments orphaned by a restart.
 *
 * A crash or restart mid-render leaves `queued` / `running` rows in
 * `scenario_fragments` that no live process owns. Interrupted renders are
 * TERMINAL, never resumed: at boot every still-`queued` / `running` fragment
 * is marked `failed` with the explicit `restart_interrupted` reason, and its
 * scene is moved to `failed` the same way the run pipeline's own failure
 * transition does. Marked this way the fragments become re-runnable again —
 * the pipeline's claim admits exactly `planned | failed` rows — so the
 * operator or the scheduler can queue a fresh take. The sweep is
 * instance-scoped: `scenario_fragments.owner_slug` records the instance
 * that claimed the fragment, and the booting instance fails only its own
 * fragments plus ownerless ones (written before owner scoping, or by a
 * process without a stable identity — those were swept globally before).
 * A sibling instance's in-flight fragments are live work there and are
 * never touched.
 */
import type { Kysely, } from "kysely";

import { FragmentStatus, SceneStatus, } from "../../db/enums-generation";
import type { DB, } from "../../db/schema";

/** Failure reason recorded on fragments orphaned by a process restart. */
export const RESTART_INTERRUPTED_REASON = "restart_interrupted";

/** Outcome of one startup reconciliation pass. */
export interface FragmentReconcileSummary {
  /** Fragments moved out of `queued` / `running` into `failed`. */
  interrupted: number;
  /** Distinct scenes of those fragments moved to `SceneStatus.Failed`. */
  scenesFailed: number;
}

/** Options for one reconciliation pass. */
export interface ReconcileInterruptedFragmentsOptions {
  /** Clock used for `updated_at`; defaults to the real clock. */
  readonly now?: () => Date;
  /**
   * Booting instance's slug (`resolveInstanceSlugOrNull()`). A string fails
   * fragments with this slug OR no owner; null/undefined fails ownerless
   * fragments only.
   */
  readonly instanceSlug?: string | null;
}

/**
 * Sweep fragments left `queued` / `running` by a dead process into `failed`.
 * @param database Kysely database handle.
 * @param options Optional injected clock for `updated_at` stamps.
 * @returns Counts of interrupted fragments and distinct failed scenes.
 * @throws Propagates database failures — boot must not continue on a dead store.
 */
export async function reconcileInterruptedFragments(
  database: Kysely<DB>,
  options: ReconcileInterruptedFragmentsOptions = {},
): Promise<FragmentReconcileSummary> {
  return await database.transaction().execute(async (tx,) => {
    const inFlight = await tx.selectFrom("scenario_fragments",)
      .select(["id", "scene_id",],)
      .where("status", "in", [FragmentStatus.Queued, FragmentStatus.Running,],)
      .$if(options.instanceSlug != null, (qb,) =>
        qb.where((eb,) =>
          eb.or([
            eb("owner_slug", "=", options.instanceSlug ?? null,),
            eb("owner_slug", "is", null,),
          ],)
        ),)
      .$if(options.instanceSlug == null, (qb,) => qb.where("owner_slug", "is", null,),)
      .execute();

    if (inFlight.length === 0) { return { interrupted: 0, scenesFailed: 0, }; }

    const clock = options.now ?? (() => new Date());
    const now = clock().toISOString();
    const interruptedResult = await tx.updateTable("scenario_fragments",).set({
      status: FragmentStatus.Failed,
      error: RESTART_INTERRUPTED_REASON,
      updated_at: now,
    },).where("id", "in", inFlight.map((row,) => row.id),).executeTakeFirst();

    const sceneIds = [...new Set(inFlight.map((row,) => row.scene_id),),];
    await tx.updateTable("scenario_scenes",).set({
      status: SceneStatus.Failed,
      updated_at: now,
    },).where("id", "in", sceneIds,).execute();

    return {
      // bun:sqlite reports the affected-row count in `numUpdatedRows`.
      interrupted: Number(interruptedResult.numUpdatedRows ?? 0n,),
      scenesFailed: sceneIds.length,
    };
  },);
}
