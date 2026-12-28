// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 300

/**
 * /battle-ish command shared helpers.
 *
 * Resolves chat participants into `Combatant`s for the battles service:
 * every non-calling participant actor that has a `character_stats` row joins
 * the roster (mirrors the /stats character-resolution model, generalized to
 * all participants). The calling user is the commander, not a combatant.
 */
import type { Kysely, } from "kysely";
import { callAux, } from "../../aux-pipeline";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema.js";
import type { EnvironmentalEffect, } from "../../frontend/battle/environmental-effects.js";
import type { CombatAction, Combatant, } from "../../rpg/combat.js";
import {
  type BattleItemView,
  type BattleWithRoster,
  buildCombatant,
  listUsableBattleItems,
  persistBattleProse,
} from "../../rpg/service/battles.js";
import {
  BATTLE_PROSE_BUDGET,
  type BattleProseCaller,
  type BattleSummary,
  buildBattleSummary,
  generateBattleProse,
  inferBattleWinner,
} from "../../rpg/service/battles/summary.js";
import { log, } from "../../rpg/service/log.js";
import { abilityModifier, proficiencyBonus, } from "../../rpg/stats.js";
import { getConditions, } from "../../worlds/conditions.js";
import { msg, } from "./i18n/system-message.js";
import type { SystemMessageDescriptor, SystemMessageParam, } from "./registry.js";

/** */
export interface ResolvedRosterItem {
  combatant: Combatant;
  actorId: string;
  name: string;
}

/** Place a character on the player or enemy side of a battle. */
export const CombatAlignment = {
  Player: "player",
  Enemy: "enemy",
} as const;
/** */
export type CombatAlignment = (typeof CombatAlignment)[keyof typeof CombatAlignment];

/**
 * Resolve the combatant roster for a chat.
 *
 * Returns one combatant per non-calling participant actor that has a
 * `character_stats` row, keyed by actor id. Participants without stats (e.g.
 * human users, narrators) are skipped. A character whose
 * `character_stats.combat_alignment` is `enemy` becomes an NPC combatant, so
 * the battle engine can reach its defeat check.
 * @param db - Database handle
 * @param chatId - Chat whose participants to resolve
 * @param callerActorId - The calling actor (excluded from the roster)
 * @returns The resolved combatants with their actor ids
 */
export async function resolveBattleRoster(
  db: Kysely<DB>,
  chatId: string,
  callerActorId: string,
): Promise<ResolvedRosterItem[]> {
  const participants = await db
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .innerJoin("character_stats", "character_stats.actor_id", "actors.id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("chat_participants.actor_id", "!=", callerActorId,)
    .select([
      "actors.id",
      "actors.display_name",
      "character_stats.level",
      "character_stats.hp",
      "character_stats.max_hp",
      "character_stats.ac",
      "character_stats.str",
      "character_stats.dex",
      "character_stats.con",
      "character_stats.int",
      "character_stats.wis",
      "character_stats.cha",
      "character_stats.combat_alignment",
    ],)
    .execute();

  return Array.from(participants, (p,) => ({
    actorId: p.id,
    name: p.display_name,
    combatant: buildCombatant(
      p.id,
      p.display_name,
      { str: p.str, dex: p.dex, con: p.con, int: p.int, wis: p.wis, cha: p.cha, },
      p.level,
      p.hp,
      p.ac,
      p.combat_alignment === CombatAlignment.Enemy,
    ),
  }),);
}

/**
 * Find a combatant in a battle roster by a loose name/id match.
 * @param combatants - The active battle's combatant roster
 * @param needle - The user-supplied target (name or id, case-insensitive)
 * @returns The matching combatant, or null
 */
export function findCombatant(
  combatants: Combatant[],
  needle: string,
): Combatant | null {
  const lower = needle.trim().toLowerCase();
  for (const c of combatants) {
    if (c.id.toLowerCase() === lower || c.name.toLowerCase().includes(lower,)) {
      return c;
    }
  }

  return null;
}

/**
 * Join combatant names into a readable roster hint.
 * @param combatants - The roster
 * @returns A comma-joined name list, or the empty-roster message when empty
 */
export function formatRosterNames(combatants: { name: string }[],): SystemMessageParam {
  if (combatants.length === 0) { return msg("assistant.battle.rosterNone",); }
  return Array.from(combatants, (c,) => c.name,).join(", ",);
}

/**
 * Describe a battle as a readable markdown block (round, roster HP/AC, turn).
 * @param battle - The battle to format
 * @returns The block's catalog descriptor
 */
export function formatBattle(battle: BattleWithRoster,): SystemMessageDescriptor {
  const acting = battle.combatants[battle.turnIndex];
  const lines: SystemMessageParam[] = battle.combatants.map((c,) =>
    msg("assistant.battle.row", {
      marker: c.id === acting?.id ? "➤ " : "  ",
      name: c.name,
      hp: Math.max(0, c.hp,),
      maxHp: c.maxHp,
      ac: c.ac,
      gone: c.hp <= 0 ? " 💀" : "",
    },)
  );

  if (acting) { lines.push(msg("assistant.battle.turn", { name: acting.name, },),); }

  // The status is shown as its persisted identifier.
  return msg("assistant.battle.report", {
    round: battle.round,
    status: battle.status,
    lines,
  },);
}

/**
 * The combatant that acts on the commander's behalf: the first player-side
 * combatant, falling back to the first roster entry (the `/attack` source
 * convention — the calling user is the commander, not a combatant).
 * @param battle - The active battle
 * @returns The acting combatant, or null with an empty roster
 */
export function actingCombatant(battle: BattleWithRoster,): Combatant | null {
  return battle.combatants.find((c,) => !c.isNpc) ?? battle.combatants[0] ?? null;
}

/** One battle-log entry as rendered by the panel's log viewer. */
export interface SerializedLogEntry {
  /** Combat action type (the log entry's indicator class). */
  type: string;
  /** Damage dealt / HP restored when the action moved HP (omitted otherwise). */
  damage?: number;
  /** Natural-20 attack (drives the entry's critical highlighting). */
  critical: boolean;
  /** Narration line for the entry. */
  description: string;
  /** Roll the entry was resolved with (omitted for entries without a roll). */
  roll?: SerializedRoll;
}

/** Roll summary for a battle-log entry: the d20 the action was resolved with. */
export interface SerializedRoll {
  /** Natural d20 face value rolled. */
  natural: number;
  /** Flat modifier applied to the roll. */
  modifier: number;
  /** Roll total after the modifier. */
  total: number;
  /** Armor class the roll was compared against. */
  dc: number;
  /** Whether the attack resolved as a hit (the backend's own verdict). */
  hit: boolean;
  /** Whether the attack was a natural-1 critical miss (the backend's verdict). */
  criticalMiss: boolean;
}

/**
 * Project a persisted roll into the payload's lean roll summary.
 *
 * Attacks resolve against the target's armor class; social negotiate checks
 * carry their own DC. The raw dice stay in the battle log; the panel only
 * needs the natural d20, the modifier, the roll total and the DC.
 * @param entry - The battle-log entry
 * @param roster - The battle roster (source of an attack target's armor class)
 * @returns The roll summary, or null when the entry carries no resolvable roll
 */
function projectRoll(entry: CombatAction, roster: Combatant[],): SerializedRoll | null {
  const attack = entry.attack;
  if (attack?.roll) {
    const target = entry.targetId ? roster.find((c,) => c.id === entry.targetId) : undefined;
    if (!target) { return null; }

    const { rawTotal, modifier, total, } = attack.roll;
    // A roll the backend cannot read must not reach the panel as a broken chip.
    if (!Number.isFinite(rawTotal,) || !Number.isFinite(modifier,) || !Number.isFinite(total,)) { return null; }

    // The hit verdict travels with the roll: the panel must not re-derive it,
    // because the backend also counts a natural 20 as a hit and a natural 1 as
    // a miss regardless of the total.
    return {
      natural: rawTotal,
      modifier,
      total,
      dc: target.ac,
      hit: attack.hit === true,
      criticalMiss: attack.criticalMiss === true,
    };
  }

  // Social negotiate is the only non-attack action that rolls dice; its DC
  // travels on the persisted check (no roster lookup needed).
  const check = entry.skillCheck;
  if (!check) { return null; }
  if (
    !Number.isFinite(check.natural,) || !Number.isFinite(check.modifier,) ||
    !Number.isFinite(check.total,) || !Number.isFinite(check.dc,)
  ) { return null; }

  return {
    natural: check.natural,
    modifier: check.modifier,
    total: check.total,
    dc: check.dc,
    hit: check.success === true,
    criticalMiss: check.criticalFailure === true,
  };
}

/**
 * Serialize the battle for a frontend action payload, including the acting
 * combatant's battle-usable items for the panel's Item group, each
 * combatant's active conditions, and the battle log.
 * @param battle - The battle to serialize
 * @param usableItems - The acting combatant's battle-usable items
 * @param environmentalEffects - World-conditions labels (empty when none apply)
 * @returns The panel `BattleView` payload
 */
export interface SerializedBattle {
  id: string;
  status: string;
  round: number;
  turnIndex: number;
  items: BattleItemView[];
  combatants: {
    id: string;
    name: string;
    hp: number;
    maxHp: number;
    initiative: number;
    conditions: string[];
    actions: number;
    bonusActions: number;
    reactions: number;
    /** Armor class (the target number for incoming attack rolls). */
    ac: number;
    /** Melee attack bonus (STR mod + proficiency), matching the /attack default. */
    attackBonus: number;
  }[];
  log: SerializedLogEntry[];
  environmentalEffects: EnvironmentalEffect[];
}

/**
 * Persisted battle payload shared by chat action payloads and the read route.
 */
export interface BattlePanelPayload {
  battle: SerializedBattle;
  summary?: BattleSummary;
}

export function serializeBattle(
  battle: BattleWithRoster,
  usableItems: BattleItemView[] = [],
  environmentalEffects: EnvironmentalEffect[] = [],
): SerializedBattle {
  const combatants = Array.from(battle.combatants, (c,) => ({
    id: c.id,
    name: c.name,
    hp: Math.max(0, c.hp,),
    maxHp: c.maxHp,
    initiative: c.initiative,
    conditions: c.conditions,
    actions: c.actions,
    bonusActions: c.bonusActions,
    reactions: c.reactions,
    ac: c.ac,
    // Mirror the engine's melee attack roll input (`/attack` defaults to STR):
    // abilityModifier(STR) + proficiencyBonus(level).
    attackBonus: abilityModifier(c.stats.str,) + proficiencyBonus(c.level,),
  }),);

  const log = Array.from(battle.log, (entry,) => {
    const serialized: SerializedLogEntry = {
      type: entry.type,
      critical: entry.attack?.criticalHit ?? entry.skillCheck?.criticalSuccess ?? false,
      description: entry.description,
    };

    if (entry.damage !== undefined) { serialized.damage = entry.damage; }

    const roll = projectRoll(entry, battle.combatants,);
    if (roll) { serialized.roll = roll; }

    return serialized;
  },);

  return {
    id: battle.id,
    status: battle.status,
    round: battle.round,
    turnIndex: battle.turnIndex,
    items: usableItems,
    combatants,
    log,
    environmentalEffects,
  };
}

/** Options for {@link loadBattlePanelPayload}. */
export interface BattlePanelOptions {
  /** App config; the LLM prose path only runs when this is supplied. */
  config?: Config;
  /** Caller user id for BYO key resolution in the prose call. */
  userId?: string;
  /** Injected prose caller (tests / alternate providers); defaults to callAux. */
  proseCaller?: BattleProseCaller;
}

/**
 * Build the persisted battle panel payload, including a deterministic summary
 * once the battle is terminal and, when configured, bounded LLM prose.
 *
 * The deterministic summary is authoritative: prose is additive and dropped on
 * timeout/error/empty output. The read route passes no config, so GETs stay
 * deterministic and never spend a model call.
 * @param db - Database handle
 * @param battle - Persisted battle to serialize
 * @param opts - Optional prose wiring (config/user/prose caller)
 * @returns Panel view plus terminal summary when applicable
 */
export async function loadBattlePanelPayload(
  db: Kysely<DB>,
  battle: BattleWithRoster,
  opts: BattlePanelOptions = {},
): Promise<BattlePanelPayload> {
  const actor = actingCombatant(battle,);
  const items = actor ? await listUsableBattleItems({ database: db, }, actor.id,) : [];
  const view = serializeBattle(battle, items, await loadBattleEnvironment(db, battle.worldId,),);
  if (battle.status === "active") { return { battle: view, }; }

  const summary = buildBattleSummary(battle, inferBattleWinner(battle,),);
  if (battle.prose) {
    // Persisted prose is served as-is: reads and repeats never spend a model call.
    summary.prose = battle.prose;
  } else {
    const caller = opts.proseCaller ??
      (opts.config ? defaultProseCaller(db, battle.chatId, opts.config, opts.userId,) : undefined);

    if (caller) {
      const prose = await generateBattleProse(battle, summary, caller,);
      if (prose) {
        summary.prose = prose;
        await persistBattleProse({ database: db, }, battle.id, prose,).catch((cause: unknown,) => {
          log().warn("Battle prose was not persisted", {
            battleId: battle.id,
            cause: cause instanceof Error ? cause.message : String(cause,),
          },);
        },);
      }
    }
  }

  return { battle: view, summary, };
}

/**
 * Default prose caller: the shared AUX pipeline, capped by the prose budget.
 * @param db - Database handle
 * @param chatId - Chat for telemetry + BYO resolution
 * @param config - App config
 * @param userId - Caller user id
 * @returns Caller returning the model's text, or null when unavailable
 */
function defaultProseCaller(
  db: Kysely<DB>,
  chatId: string,
  config: Config,
  userId: string | undefined,
): BattleProseCaller {
  return async (messages,) => {
    const result = await callAux("battle-summary", config, db, messages, {
      userId,
      chatId,
      maxTokens: BATTLE_PROSE_BUDGET.maxTokens,
      timeoutMs: BATTLE_PROSE_BUDGET.timeoutMs,
      temperature: BATTLE_PROSE_BUDGET.temperature,
    },);

    return result?.content ?? null;
  };
}

/**
 * Load the battle world's current conditions as panel effect labels.
 * Best-effort: empty when the battle has no world or conditions are unreadable.
 * @param db - Database handle
 * @param worldId - Battle world id (null when the battle is world-less)
 * @returns Environment effect labels for the panel header
 */
export async function loadBattleEnvironment(
  db: Kysely<DB>,
  worldId: string | null,
): Promise<EnvironmentalEffect[]> {
  if (!worldId) { return []; }
  try {
    const snapshot = await getConditions({ db, worldId, },);
    return [
      { name: `Weather: ${snapshot.weather}`, },
      { name: `Season: ${snapshot.season}`, },
    ];
  } catch (cause) {
    log().warn("Battle environment lookup skipped", {
      worldId,
      cause: cause instanceof Error ? cause.message : String(cause,),
    },);

    return [];
  }
}
