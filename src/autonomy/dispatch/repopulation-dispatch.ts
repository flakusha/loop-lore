// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/autonomy/dispatch/repopulation-dispatch.ts — the `repopulation` tick
 * target.
 *
 * Thin, stateless adapter (same shape as ./travel-dispatch): read the tick
 * index and hand (worldId, tick, db) to the bestiary repopulation engine.
 * The admin force-spawn path never calls this engine — it mutates
 * population rows directly — so there is no double counting.
 *
 * `bypass` short-circuits the target entirely (returns a skipped result
 * without touching the database). The default is not bypassed.
 */
import { applyRepopulationTick, } from "../../rpg/bestiary-repopulation";
import { readTickIndex, } from "../scheduler/types";
import type { AutonomyDispatch, AutonomyDispatchContext, AutonomyDispatchResult, } from "../scheduler/types";

/** Options for {@link createRepopulationDispatch}. */
export interface RepopulationDispatchOptions {
  /** Telemetry/outcome name. Defaults to `repopulation`. */
  name?: string;
  /** When true the target skips every tick without running the engine.
   *  Defaults to false. */
  bypass?: boolean;
}

/**
 * Build the `repopulation` dispatch target.
 * @param opts optional name and bypass flag
 * @returns a target that advances species repopulation
 */
export function createRepopulationDispatch(
  opts: RepopulationDispatchOptions = {},
): AutonomyDispatch {
  const name = opts.name ?? "repopulation";
  const bypass = opts.bypass ?? false;

  return {
    name,
    async run(ctx: AutonomyDispatchContext,): Promise<AutonomyDispatchResult> {
      if (bypass) { return { skipped: "repopulation_bypassed", }; }
      const tick = (await readTickIndex(ctx,)) ?? 0;
      const result = await applyRepopulationTick(ctx.worldId, tick, ctx.db,);
      if (result.changes.length > 0) { return { dispatched: result.changes.length, }; }
      return { skipped: "no_repopulation", };
    },
  };
}
