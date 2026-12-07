// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Startup reconciliation for IVSS scenario fragments orphaned by a restart.
 *
 * Per-subsystem verdict (TASK-validate-interrupted-work-against-provider-
 * completion-before): IVSS fragments — provider completion IS observable
 * once the run pipeline has stamped the ComfyUI prompt id
 * (`scenario_fragments.provider_job_id`), so a render that finished while
 * the process was down is ADOPTED at boot: the sweep polls the provider,
 * and on a finished verdict persists the clip + latent and marks the
 * fragment Completed / scene Ready via `settleFragmentOutputs`. A render
 * that is still running, failed, unknown to the provider, or unreachable at
 * boot is failed (terminal) exactly as before, and a honkbox-offloaded
 * render carries a honkbox job id ComfyUI does not know, so it always
 * fails. Emotion-avatar jobs — NOT observable (synchronous per-slot
 * provider await; `generation_jobs` keeps no provider handle): failed
 * without asking. Harness queue turns — NOT observable (no session
 * survives the restart and the turn row has no resumable handle): failed
 * without asking.
 *
 * Interrupted renders without adoption are TERMINAL, never resumed: they
 * are marked `failed` with the explicit `restart_interrupted` reason and
 * their scenes move to `failed` the same way the run pipeline's own failure
 * transition does. Marked this way the fragments become re-runnable again —
 * the pipeline's claim admits exactly `planned | failed` rows — so the
 * operator or the scheduler can queue a fresh take. The sweep is
 * instance-scoped: `scenario_fragments.owner_slug` records the instance
 * that claimed the fragment, and the booting instance touches only its own
 * fragments plus ownerless ones (written before owner scoping, or by a
 * process without a stable identity — those were swept globally before).
 * A sibling instance's in-flight fragments are live work there and are
 * never touched.
 *
 * Operator scope (`ownerSlug`): the same sweep against ONE retired or renamed
 * instance — only fragments carrying exactly that slug are selected, never
 * ownerless ones. `mode: "preview"` selects the same rows and only counts
 * them. An operator pass passes no provider, so nothing is adopted: the
 * retired instance's renders are failed, never resumed here.
 *
 * Transaction discipline: the in-flight rows are read OUTSIDE any
 * transaction and the provider poll/adoption happens before the failure
 * transaction, so no transaction is ever held open across a provider call.
 * A rejected poll or adoption logs one warn and that row joins the failure
 * batch; a storage error from our own statements still propagates (boot
 * must not continue on a dead store).
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";

import { FragmentStatus, SceneStatus, } from "../../db/enums-generation";
import {
  type BootOwnerScope,
  type ExactOwnerScope,
  ownerSlugExpression,
  type SweepMode,
} from "../../db/owner-slug-scope";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import type { IvssRestartProvider, } from "./restart-provider";
import { settleFragmentOutputs, } from "./settle-outputs";

/** Failure reason recorded on fragments orphaned by a process restart. */
export const RESTART_INTERRUPTED_REASON = "restart_interrupted";

/** Outcome of one startup reconciliation pass. */
export interface FragmentReconcileSummary {
  /** Fragments moved out of `queued` / `running` into `failed`. */
  interrupted: number;
  /** Fragments whose finished provider outputs were adopted at boot. */
  adopted: number;
  /** Distinct scenes of the failed fragments moved to `SceneStatus.Failed`. */
  scenesFailed: number;
}

/** Knobs of one reconciliation pass shared by both owner scopes. */
export interface FragmentSweepKnobs {
  /** Clock used for `updated_at` stamps; defaults to the real clock. */
  readonly now?: () => Date;
  /** `preview` only counts the fragments a pass would fail; default `apply`. */
  readonly mode?: SweepMode;
  /**
   * Provider seam for adoption. Absent or null: every in-flight fragment is
   * failed exactly as before — no boot ever waits on a provider without a
   * configured ComfyUI video backend.
   */
  readonly provider?: IvssRestartProvider | null;
}

/**
 * Options for one reconciliation pass: boot scope (own + ownerless rows) or
 * exact operator scope (`ownerSlug`), plus the knobs.
 */
export type ReconcileInterruptedFragmentsOptions = (BootOwnerScope | ExactOwnerScope) & FragmentSweepKnobs;

/** Distinct scene ids of the given in-flight fragments. */
function sceneIdsOf(rows: ReadonlyArray<{ readonly id: string; readonly scene_id: string }>,): string[] {
  return [...new Set(rows.map((row,) => row.scene_id),),];
}

/**
 * Sweep fragments left `queued` / `running` by a dead process: adopt the
 * ones the provider finished, fail the rest.
 * @param database Kysely database handle.
 * @param options Optional clock, instance slug and provider seam.
 * @returns Counts of adopted, failed and scene-failed rows.
 * @throws Propagates database failures — boot must not continue on a dead store.
 */
export async function reconcileInterruptedFragments(
  database: Kysely<DB>,
  options: ReconcileInterruptedFragmentsOptions = {},
): Promise<FragmentReconcileSummary> {
  const log = getChildLogger("ivss-restart",);
  const clock = options.now ?? (() => new Date());

  // Read outside any transaction: the provider calls below must never run
  // while a transaction is open.
  const inFlight = await database.selectFrom("scenario_fragments",)
    .select(["id", "scene_id", "provider_job_id",],)
    .where("status", "in", [FragmentStatus.Queued, FragmentStatus.Running,],)
    .where((eb,) => ownerSlugExpression(eb, eb.ref("owner_slug",), options,))
    .execute();

  if (inFlight.length === 0) { return { interrupted: 0, adopted: 0, scenesFailed: 0, }; }

  if (options.mode === "preview") {
    return {
      interrupted: inFlight.length,
      adopted: 0,
      scenesFailed: sceneIdsOf(inFlight,).length,
    };
  }

  let adopted = 0;
  const failedIds: string[] = [];

  for (const row of inFlight) {
    const provider = options.provider;
    if (!provider || !row.provider_job_id) {
      failedIds.push(row.id,);
      continue;
    }

    try {
      const verdict = await provider.poll(row.provider_job_id,);
      if (!verdict.done) {
        failedIds.push(row.id,);
        continue;
      }

      const lineage = await database.selectFrom("scenario_scenes",)
        .innerJoin("scenarios", "scenarios.id", "scenario_scenes.scenario_id",)
        .select(["scenarios.world_id", "scenarios.owner_id",],)
        .where("scenario_scenes.id", "=", row.scene_id,).executeTakeFirstOrThrow();

      await settleFragmentOutputs({
        database,
        client: provider,
        uploadDir: provider.uploadDir,
        ownerId: lineage.owner_id,
        fragmentId: row.id,
        sceneId: row.scene_id,
        worldId: lineage.world_id,
        fileKey: randomUUID(),
        refs: verdict.refs,
        ...(options.now ? { now: () => clock().getTime(), } : {}),
      },);

      adopted += 1;
    } catch (error) {
      log?.warn("IVSS restart adoption failed", {
        fragmentId: row.id,
        reason: error instanceof Error ? error.message : String(error,),
      },);

      failedIds.push(row.id,);
    }
  }

  if (failedIds.length === 0) {
    return { interrupted: 0, adopted, scenesFailed: 0, };
  }

  const apply = async (
    handle: Kysely<DB>,
  ): Promise<{ interrupted: number; scenesFailed: number }> => {
    const now = clock().toISOString();
    const interruptedResult = await handle.updateTable("scenario_fragments",).set({
      status: FragmentStatus.Failed,
      error: RESTART_INTERRUPTED_REASON,
      updated_at: now,
    },).where("id", "in", failedIds,).executeTakeFirst();

    const sceneIds = sceneIdsOf(
      inFlight.filter((row,) => failedIds.includes(row.id,)),
    );

    await handle.updateTable("scenario_scenes",).set({
      status: SceneStatus.Failed,
      updated_at: now,
    },).where("id", "in", sceneIds,).execute();

    return {
      // bun:sqlite reports the affected-row count in `numUpdatedRows`.
      interrupted: Number(interruptedResult.numUpdatedRows ?? 0n,),
      scenesFailed: sceneIds.length,
    };
  };

  // A caller already inside a transaction (operator owner sweep) contributes
  // to that transaction instead of opening a nested one; `apply` always runs
  // on the handle it is given, never the outer database.
  const summary = database.isTransaction
    ? await apply(database,)
    : await database.transaction().execute(apply,);

  return { ...summary, adopted, };
}
