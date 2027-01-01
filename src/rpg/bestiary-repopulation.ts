// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/rpg/bestiary-repopulation.ts — tick-driven bestiary repopulation.
 *
 * On each world tick this engine scans the world's `location_population`
 * rows, reads each species' `generation_json.repopulation` rule, and when
 * the rule's `interval` has elapsed since `last_spawn_tick`, rolls
 * `probabilityPerTick` to add one individual up to `cap`.
 *
 * Mode semantics (epic-enemies-monsters `RepopulationRule` has only
 * mode/interval/cap/probabilityPerTick — no hour or season field):
 * - `circadian`: due every `interval` ticks; the roll seed additionally
 *   includes the world's current game hour, so the outcome follows the
 *   day/night cycle without inventing a field the epic does not define.
 * - `seasonal`: due every `interval` ticks; the roll seed additionally
 *   includes the current season (`seasonAt`), so outcomes follow the
 *   season in the same spirit.
 * - `manual`: never incremented by this engine — population changes only
 *   through the admin force-spawn path.
 * - `harvest-regrowth` and `ecology`: valid modes per the epic but their
 *   semantics are not defined yet; this engine deliberately skips them
 *   (no-ops) rather than inventing behaviour.
 *
 * Every roll is `mulberry32(hashSeed(worldId, speciesId, locationId,
 * currentTick, ...cycle-key))`: deterministic per (world, species,
 * location, tick) — never `Math.random`.
 */
import type { Kysely, } from "kysely";
import { hashSeed, mulberry32, } from "../autonomy/rng";
import type { DB, } from "../db/schema";
import { withTransaction, } from "../db/transaction";
import { seasonAt, } from "../worlds/conditions-rules";
import { createTimescaleService, } from "../worlds/timescale";
import { parseRepopulationRule, type RepopulationRule, } from "./bestiary-catalog";

/** Modes this engine implements. `manual` is handled as an explicit
 *  never-increment; `harvest-regrowth`/`ecology` stay unimplemented. */
const ENGINE_MODES: ReadonlySet<RepopulationRule["mode"]> = new Set(
  [
    "circadian",
    "seasonal",
  ] as const,
);

/** One population change made by a repopulation tick. */
export interface RepopulationChange {
  locationId: string;
  speciesId: string;
  before: number;
  after: number;
}

/** Result of one {@link applyRepopulationTick} run for one world. */
export interface RepopulationResult {
  /** Population rows that changed, in scan order. */
  changes: RepopulationChange[];
  /** Rows this engine did not consider: no (valid) rule, a `manual`
   *  species, or a not-yet-implemented mode. Not-due rows are neither
   *  changed nor counted. */
  skipped: number;
}

/**
 * Run one repopulation tick for one world.
 * @param worldId world being ticked
 * @param currentTick index of the tick being computed
 * @param db database handle
 * @returns the changed (locationId, speciesId, before, after) tuples plus
 *   the skipped-row count
 */
export async function applyRepopulationTick(
  worldId: string,
  currentTick: number,
  db: Kysely<DB>,
): Promise<RepopulationResult> {
  return await withTransaction(db, async (trx,) => {
    const rows = await trx
      .selectFrom("location_population as lp",)
      .innerJoin("locations as l", "l.id", "lp.location_id",)
      .innerJoin("bestiary_entries as be", "be.id", "lp.species_id",)
      .where("l.world_id", "=", worldId,)
      .where("be.world_id", "=", worldId,)
      .select([
        "lp.location_id",
        "lp.species_id",
        "lp.count",
        "lp.last_spawn_tick",
        "be.generation_json",
      ],)
      .execute();

    const changes: RepopulationChange[] = [];
    let skipped = 0;
    let worldClock: { hour: number; season: string } | null = null;

    for (const row of rows) {
      const rule = parseRepopulationRule(row.generation_json ?? null,);
      if (rule === null || !ENGINE_MODES.has(rule.mode,)) {
        skipped += 1;
        continue;
      }

      const lastSpawnTick = row.last_spawn_tick ?? null;
      if (lastSpawnTick !== null && currentTick - lastSpawnTick < rule.interval) {
        continue;
      }

      // The cycle key (game hour / season) is only needed once a rule is
      // actually due, and the clock read is world-wide: do it lazily.
      if (worldClock === null) {
        const worldTime = await createTimescaleService(trx,).currentWorldTime(worldId,);
        worldClock = {
          hour: worldTime.hour,
          season: seasonAt(worldTime.advancedMinutes,),
        };
      }

      const cycleKey = rule.mode === "circadian" ? worldClock.hour : worldClock.season;
      const draw = mulberry32(hashSeed(worldId, row.species_id, row.location_id, currentTick, cycleKey,),)();
      const before = row.count;
      const after = draw < rule.probabilityPerTick && before < rule.cap ? before + 1 : before;

      // Every due row is stamped exactly once per elapsed interval —
      // spawned, lost roll, or already at cap — so nothing re-rolls on
      // every subsequent tick. The increment itself is one conditional
      // UPDATE guarded by `count < cap`, so a simultaneous cull that
      // raced this transaction cannot push the row past `cap`, and its
      // affected-row count decides what `changes` reports: only
      // increments the database actually applied are named.
      let stamped = false;
      if (after > before) {
        const applied = await trx
          .updateTable("location_population",)
          .set({ count: after, last_spawn_tick: currentTick, },)
          .where("location_id", "=", row.location_id,)
          .where("species_id", "=", row.species_id,)
          .where("count", "<", rule.cap,)
          .executeTakeFirst();

        if (Number(applied?.numUpdatedRows,) > 0) {
          changes.push({ locationId: row.location_id, speciesId: row.species_id, before, after, },);
          stamped = true;
        }
      }

      if (!stamped) {
        await trx
          .updateTable("location_population",)
          .set({ last_spawn_tick: currentTick, },)
          .where("location_id", "=", row.location_id,)
          .where("species_id", "=", row.species_id,)
          .execute();
      }
    }

    return { changes, skipped, };
  },);
}
