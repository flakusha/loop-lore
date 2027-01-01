// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/locations/travel-encounters.ts — auto-trigger a travel encounter on arrival.
 *
 * Gated by the `assistant.encounterTriggerChance` (0..1) and
 * `assistant.encounterCooldownMinutes` system_config keys. The cooldown cursor
 * is the world newest `encounter_rolls.rolled_at` row, so it survives restarts
 * and needs no new table or column.
 */
import type { Kysely, } from "kysely";
import { getConfigValue, } from "../admin/config";
import { hashSeed, mulberry32, } from "../autonomy/rng";
import { ASSISTANT_DEFAULTS, } from "../config/sections/assistant";
import type { DB, } from "../db/schema";
import { toDate, } from "../utils/date";
import type { RollEncounterResult, } from "../worlds/encounter-types";
import { rollEncounter, } from "../worlds/random-encounters";

const CHANCE_KEY = "assistant.encounterTriggerChance";
const COOLDOWN_KEY = "assistant.encounterCooldownMinutes";

async function numberConfig(
  db: Kysely<DB>,
  key: string,
  fallback: number,
): Promise<number> {
  const raw = await getConfigValue(db, key,);
  if (raw === undefined) { return fallback; }
  const parsed = Number(raw,);
  return Number.isFinite(parsed,) ? parsed : fallback;
}

/**
 * Roll the world travel encounter table for an arrival if the probability
 * gate passes and the per-world cooldown has elapsed. Never throws: a miss,
 * missing world, or lookup error returns undefined so a travel tick cannot
 * be broken by encounter state.
 * @param db database handle
 * @param input world/stop/tick/now for the roll
 * @returns the roll result when the gate ran, or undefined when suppressed
 */
export async function maybeAutoTriggerTravelEncounter(
  db: Kysely<DB>,
  input: { worldId: string; locationId?: string; tickIndex: number; now: Date },
): Promise<RollEncounterResult | undefined> {
  try {
    const chance = Math.min(
      1,
      Math.max(0, await numberConfig(db, CHANCE_KEY, ASSISTANT_DEFAULTS.encounterTriggerChance,),),
    );

    if (chance <= 0) { return undefined; }

    const cooldownMinutes = Math.max(
      0,
      await numberConfig(db, COOLDOWN_KEY, ASSISTANT_DEFAULTS.encounterCooldownMinutes,),
    );

    if (cooldownMinutes > 0) {
      const row = await db
        .selectFrom("encounter_rolls",)
        .select((eb,) => eb.fn.max<string>("rolled_at",).as("lastRolled",))
        .where("world_id", "=", input.worldId,)
        .executeTakeFirst();

      if (row?.lastRolled !== null && row?.lastRolled !== undefined) {
        const elapsed = input.now.getTime() - toDate(row.lastRolled,).getTime();
        if (elapsed < cooldownMinutes * 60_000) { return undefined; }
      }
    }

    const seed = hashSeed("travel-encounter", input.worldId, input.locationId ?? "", input.tickIndex,);
    const draw = mulberry32(seed,)();
    if (draw >= chance) { return undefined; }

    return await rollEncounter({
      db,
      input: {
        worldId: input.worldId,
        locationId: input.locationId,
        triggerType: "travel_based",
        travelPhase: "arrival",
        rngSeed: seed,
        now: input.now,
      },
    },);
  } catch {
    return undefined;
  }
}
