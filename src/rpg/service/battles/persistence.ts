// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Battles persistence layer: DB reads/writes + roster materialization. */

import type { CombatAction, Combatant, } from "../../../rpg/combat.js";
import { jsonParseOr, safeJsonStringify, } from "../../../utils.js";
import { log, } from "../log.js";
import type { RpgServiceDeps, } from "../types.js";
import {
  type BattleRow,
  BattleStatus,
  type BattleWithRoster,
} from "./types.js";

import { BATTLE_PROSE_BUDGET, } from "./summary.js";

/**
 * @param deps
 * @param chatId
 * @returns {Promise<BattleWithRoster | null>}
 */
export async function getActiveBattle(
  deps: RpgServiceDeps,
  chatId: string,
): Promise<BattleWithRoster | null> {
  const row = await deps.database
    .selectFrom("battles",)
    .selectAll()
    .where("chat_id", "=", chatId,)
    .where("status", "=", BattleStatus.Active,)
    .executeTakeFirst();

  return row ? materialize(row,) : null;
}

/**
 * Fetch a battle by id.
 * @param deps - Service dependencies
 * @param battleId - Battle id
 * @returns The battle roster, or null when not found
 */
export async function getBattle(
  deps: RpgServiceDeps,
  battleId: string,
): Promise<BattleWithRoster | null> {
  const row = await deps.database
    .selectFrom("battles",)
    .selectAll()
    .where("id", "=", battleId,)
    .executeTakeFirst();

  return row ? materialize(row,) : null;
}

/**
 * Resolve an attack against a target combatant and persist the result.
 *
 * Rolls attack + damage via the combat engine, applies damage to the target,
 * consumes the attacker's action, and saves the roster. A battle ends
 * automatically when one side is fully defeated.
 * @param deps - Service dependencies
 * @param params - Attack resolution parameters
 * @param battleId
 * @returns The resolved attack + updated roster + end-of-battle state
 * @throws {Error} When the battle is missing or not active.
 */
export async function requireActiveBattle(
  deps: RpgServiceDeps,
  battleId: string,
): Promise<BattleWithRoster> {
  const battle = await getBattle(deps, battleId,);
  if (!battle) {
    throw new Error(`Battle ${battleId} not found.`,);
  }

  if (battle.status !== BattleStatus.Active) {
    throw new Error(`Battle ${battleId} is ${battle.status}, not active.`,);
  }

  return battle;
}

/**
 * @param deps
 * @param battleId
 * @param round
 * @param turnIndex
 * @param combatants
 * @param logEntries
 * @param status
 * @param readUpdatedAt - The `updated_at` of the battle row the action was computed from; a concurrent write since that read makes this update a no-op that throws.
 * @throws {Error} When roster/log serialization fails or the battle was concurrently modified.
 * @returns {Promise<void>}
 */
export async function persistBattle(
  deps: RpgServiceDeps,
  battleId: string,
  round: number,
  turnIndex: number,
  combatants: Combatant[],
  logEntries: CombatAction[],
  status: BattleStatus,
  readUpdatedAt: string,
): Promise<void> {
  const serializedRoster = safeJsonStringify(combatants,);
  if (!serializedRoster.ok) {
    throw new Error(`Failed to serialize roster: ${serializedRoster.error.message}`,);
  }

  const serializedLog = safeJsonStringify(logEntries,);
  if (!serializedLog.ok) {
    throw new Error(`Failed to serialize log: ${serializedLog.error.message}`,);
  }

  const endedAt = status === BattleStatus.Active ? null : new Date().toISOString();

  const result = await deps.database
    .updateTable("battles",)
    .set({
      round,
      turn_index: turnIndex,
      combatants: serializedRoster.value,
      log: serializedLog.value,
      status,
      ended_at: endedAt,
      updated_at: new Date().toISOString(),
    },)
    .where("id", "=", battleId,)
    .where("status", "=", BattleStatus.Active,)
    // Optimistic concurrency: the write must land on the same snapshot the
    // action was computed from, not just on any still-active row.
    .where("updated_at", "=", readUpdatedAt,)
    .executeTakeFirst();

  if (Number(result.numUpdatedRows ?? 0,) === 0) {
    throw new Error(`Battle ${battleId} is no longer active (concurrent modification)`,);
  }
}

/**
 * Persist accepted prose on a battle so later reads serve it without a model
 * call. Empty/whitespace prose is ignored; long prose is truncated to the
 * prose budget.
 * @param deps - Service dependencies
 * @param battleId - Battle to attach the prose to
 * @param prose - Raw prose from the model or a previous summary
 */
export async function persistBattleProse(
  deps: RpgServiceDeps,
  battleId: string,
  prose: string | null | undefined,
): Promise<void> {
  const text = typeof prose === "string" ? prose.replaceAll("```", "",).trim() : "";
  if (text === "") { return; }

  const bounded = text.length > BATTLE_PROSE_BUDGET.maxProseChars
    ? text.slice(0, BATTLE_PROSE_BUDGET.maxProseChars,).trimEnd()
    : text;

  await deps.database
    .updateTable("battles",)
    .set({ prose: bounded, },)
    .where("id", "=", battleId,)
    .execute();
}

/**
 * Map a persisted battles row to a BattleWithRoster.
 * @param row
 */
function materialize(row: BattleRow,): BattleWithRoster {
  const parsedRoster = jsonParseOr<Combatant[]>(row.combatants, [],);
  if (!Array.isArray(parsedRoster,)) {
    log().warn("Battle roster is not an array; defaulting to empty", { battleId: row.id, },);
  }

  const parsedLog = jsonParseOr<CombatAction[]>(row.log, [],);
  if (!Array.isArray(parsedLog,)) {
    log().warn("Battle log is not an array; defaulting to empty", { battleId: row.id, },);
  }

  return {
    id: row.id,
    chatId: row.chat_id,
    worldId: row.world_id,
    status: row.status as BattleStatus,
    round: row.round,
    turnIndex: row.turn_index,
    combatants: Array.isArray(parsedRoster,) ? parsedRoster : [],
    log: Array.isArray(parsedLog,) ? parsedLog : [],
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
    prose: row.prose ?? null,
  };
}
