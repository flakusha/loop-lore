// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battles Service — durable, per-chat RPG encounters.
 *
 * Split across:
 * - `types.ts` — battle types, `BattleStatus`, `buildCombatant`
 * - `persistence.ts` — DB reads/writes + roster materialization
 * - `actions.ts` — combat actions (attack/heal/turn advancement)
 *
 * This barrel re-exports the full public API; importers use
 * `src/rpg/service/battles` unchanged.
 */
import { generateLoot, type LootTableEntry, } from "../../battle/index.js";
import { persistRolledLoot, } from "../../routes/battle/loot-writeback.js";
import { writeChatLocation, } from "../../routes/chats/extras.js";
import {
  rollInitiative,
  sortByInitiative,
} from "../../rpg/combat.js";
import { safeJsonStringify, } from "../../utils.js";
import { getActiveBattle, getBattle, } from "./battles/persistence.js";
import { snapshotBattlePrep, } from "./battles/reconciliation.js";
import { BattleStatus, type BattleWithRoster, type StartBattleParams, } from "./battles/types.js";
import { log, } from "./log.js";
import type { RpgServiceDeps, } from "./types.js";

export * from "./battles/actions.js";
export * from "./battles/items.js";
export * from "./battles/persistence.js";
export * from "./battles/reconciliation.js";
export * from "./battles/social.js";
export * from "./battles/summary.js";
export * from "./battles/triggers.js";
export * from "./battles/types.js";

/** Optional return-leg payload for a terminal battle. */
export interface EndBattleWriteback {
  /** Destination location; defaults to the chat's current location. */
  locationId?: string;
  /** Loot table rolled once at battle end. No loot leg when absent. */
  lootTable?: LootTableEntry[];
  /** Monster level used for the loot roll. */
  monsterLevel?: number;
  /** Dedupe key; defaults to `battle:<battleId>`. */
  rollId?: string;
}
/**
 * @param deps
 * @param params
 * @throws {Error} When an active battle already exists in the chat or the roster cannot be serialized.
 * @returns {Promise<BattleWithRoster>}
 */
export async function startBattle(
  deps: RpgServiceDeps,
  params: StartBattleParams,
): Promise<BattleWithRoster> {
  const existing = await getActiveBattle(deps, params.chatId,);
  if (existing) {
    throw new Error(`An active battle already exists in this chat (${existing.id}).`,);
  }

  const withInitiative = Array.from(params.combatants, (c,) => ({
    ...c,
    initiative: rollInitiative(c,).total,
  }),);

  const sorted = sortByInitiative(withInitiative,);
  const serialized = safeJsonStringify(sorted,);
  if (!serialized.ok) {
    throw new Error(`Failed to serialize battle roster: ${serialized.error.message}`,);
  }

  const id = crypto.randomUUID();
  await deps.database
    .insertInto("battles",)
    .values({
      id,
      chat_id: params.chatId,
      world_id: params.worldId ?? null,
      status: BattleStatus.Active,
      round: 1,
      turn_index: 0,
      combatants: serialized.value,
      log: "[]",
      created_by: params.createdBy,
    },)
    .execute();

  log().debug("Started battle", { id, chatId: params.chatId, },);
  // D5-A pre-battle preparation snapshot (best-effort; informs settlement).
  // Ambush battles skip the prep beat (B3: defenders start surprised).
  await snapshotBattlePrep(deps.database, withInitiative.map((c,) => c.id), params.ambush ?? false,).catch(
    (cause: unknown,) => {
      log().warn("Battle prep snapshot skipped", {
        battleId: id,
        cause: cause instanceof Error ? cause.message : String(cause,),
      },);
    },
  );

  // Return the MATERIALIZED row: a fabricated stamp would disagree with the
  // DB-written `updated_at`, and the action flows CAS their battle writes on
  // exactly that value.
  const created = await getBattle(deps, id,);
  if (!created) {
    throw new Error(`Battle ${id} vanished immediately after creation.`,);
  }

  return created;
}

/**
 * Fetch an active battle for a chat.
 * @param deps - Service dependencies
 * @param chatId - Chat to look up
 * @param battleId
 * @param status
 * @returns The active battle roster, or null when none active
 * @throws {Error} When the battle is missing or not active.
 */
export async function endBattle(
  deps: RpgServiceDeps,
  battleId: string,
  status: Exclude<BattleStatus, "active">,
  writeback: EndBattleWriteback = {},
): Promise<void> {
  const battle = await getBattle(deps, battleId,);
  if (!battle) {
    throw new Error(`Battle ${battleId} not found.`,);
  }

  if (battle.status !== BattleStatus.Active) {
    throw new Error(`Battle ${battleId} is not active.`,);
  }

  await deps.database
    .updateTable("battles",)
    .set({ status, ended_at: new Date().toISOString(), updated_at: new Date().toISOString(), },)
    .where("id", "=", battleId,)
    .execute();

  log().debug("Ended battle", { battleId, status, },);

  // Best-effort return leg: bookkeeping failures never fail resolution.
  await writebackBattleToWorld(deps.database, battle, writeback,);
}

/**
 * Reuse the user-facing chat-location transaction and the loot mint leg on
 * a terminal battle. Skips an unchanged location so a repeated end cannot
 * duplicate location events; loot dedupes on `battle:<id>`.
 * @param database db handle
 * @param battle the just-ended battle
 * @param writeback optional destination and loot table
 */
async function writebackBattleToWorld(
  database: RpgServiceDeps["database"],
  battle: BattleWithRoster,
  writeback: EndBattleWriteback,
): Promise<void> {
  try {
    if (!battle.worldId) { return; }

    const chat = await database
      .selectFrom("chats",)
      .select(["world_id", "current_location_id",],)
      .where("id", "=", battle.chatId,)
      .executeTakeFirst();

    if (!chat || chat.world_id !== battle.worldId) { return; }

    const locationId = writeback.locationId ?? chat.current_location_id;
    if (!locationId) { return; }

    if (chat.current_location_id !== locationId) {
      const res = await writeChatLocation(database, {
        chatId: battle.chatId,
        userId: battle.createdBy,
        userRole: null,
        locationId,
        source: "auto",
      },);

      if (res.status >= 400) {
        log().warn("Battle location writeback refused", { battleId: battle.id, status: res.status, },);
        return;
      }
    }

    if (!writeback.lootTable?.length) { return; }
    const loot = generateLoot(writeback.lootTable, writeback.monsterLevel ?? 1,);
    if (loot.length === 0) { return; }

    const res = await persistRolledLoot(database, {
      loot,
      worldId: battle.worldId,
      locationId,
      rollId: writeback.rollId ?? `battle:${battle.id}`,
    },);

    if (res.status >= 400) {
      log().warn("Battle loot writeback refused", { battleId: battle.id, status: res.status, },);
    }
  } catch (cause) {
    log().warn("Battle writeback skipped", {
      battleId: battle.id,
      cause: cause instanceof Error ? cause.message : String(cause,),
    },);
  }
}
