// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared `rpg_quests` mechanic guard for quest entry points.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { checkMechanicEnabled, RpgMechanic, type WorldGateResult, } from "../../rpg/service/world-gate";

/**
 * Check whether the `rpg_quests` mechanic is enabled for a world.
 * @param database
 * @param worldId
 * @returns world gate result
 */
export function checkQuestsEnabled(
  database: Kysely<DB>,
  worldId: string,
): Promise<WorldGateResult> {
  return checkMechanicEnabled(database, worldId, RpgMechanic.Quests,);
}
