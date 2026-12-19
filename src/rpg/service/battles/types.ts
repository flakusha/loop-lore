// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Battles service types + combatant builder. */

import {
  type AttackResult,
  type CombatAction,
  type Combatant,
  type DamageType,
  initCombatant,
} from "../../../rpg/combat.js";
import type { DiceSides, } from "../../../rpg/dice.js";
import type { StatBlock, } from "../../../rpg/stats.js";
/** Battle lifecycle states. */
export const BattleStatus = {
  Active: "active",
  Completed: "completed",
  Abandoned: "abandoned",
} as const;
/** */
export type BattleStatus = (typeof BattleStatus)[keyof typeof BattleStatus];

/** A battle with its in-memory roster materialized from the persisted JSON. */
export interface BattleWithRoster {
  id: string;
  chatId: string;
  worldId: string | null;
  status: BattleStatus;
  round: number;
  turnIndex: number;
  combatants: Combatant[];
  log: CombatAction[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  /** Persisted LLM prose summary; absent when none was generated (D4-B). */
  prose?: string | null;
}

/** Battle start parameters. `ambush` skips the prep beat. */
export interface StartBattleParams {
  chatId: string;
  worldId?: string | null;
  createdBy: string;
  combatants: Combatant[];
  ambush?: boolean;
}

/** */
export interface AttackParams {
  battleId: string;
  attackerId: string;
  targetId: string;
  attackAbility: "str" | "dex";
  damageDice: number;
  damageSides: DiceSides;
  damageType?: DamageType;
  extraDamage?: number;
}

/** How an attack resolved, plus whether it ended the battle. */
export interface ResolvedAttack {
  /** The combat-engine attack result. */
  attack: AttackResult;
  /** Updated roster after the attack. */
  combatants: Combatant[];
  /** Battle completed as a side was defeated. */
  over: boolean;
  winner: "player" | "enemy" | null;
  /** Battlerow id when over (for matching). */
  battleId: string;
}

/** */
export interface HealParams {
  battleId: string;
  targetId: string;
  amount: number;
}

/** */
export interface ResolvedHeal {
  /** Updated combatant after healing. */
  combatant: Combatant;
  /** Full roster after healing. */
  combatants: Combatant[];
  /** Amount healed (clamped to max HP). */
  healed: number;
  battleId: string;
}

/**
 * Social verbs the battle panel surfaces. A subset of the social-integration
 * `SocialCombatAction` union — the verbs backed by the implemented
 * calculators (`src/battle/social-integration`).
 */
export type BattleSocialAction = "intimidate" | "taunt" | "negotiate" | "surrender";

/** Social verbs accepted by `/battle social`, parsed from command args. */
export const BATTLE_SOCIAL_ACTIONS: readonly BattleSocialAction[] = [
  "intimidate",
  "taunt",
  "negotiate",
  "surrender",
];

/**
 * Parse a social verb from a raw command arg.
 * @param raw - First argument of `/battle social` (any casing)
 * @returns The canonical verb, or null when unrecognized
 */
export function parseSocialAction(raw: string | undefined,): BattleSocialAction | null {
  const needle = (raw ?? "").trim().toLowerCase();
  return (BATTLE_SOCIAL_ACTIONS as readonly string[]).includes(needle,)
    ? needle as BattleSocialAction
    : null;
}

/** A consumable inventory item usable in battle (serialized for the panel). */
export interface BattleItemView {
  /** `actor_items` row id. */
  id: string;
  /** Item name (as sent back by `/battle use`). */
  name: string;
  /** Stacked units remaining. */
  quantity: number;
}

/** */
export interface UseItemParams {
  battleId: string;
  /** Acting combatant (the item's owner in the roster). */
  actorId: string;
  /** Target combatant; defaults to the actor itself. */
  targetId?: string;
  /** `actor_items` id or (loose) item name to use. */
  itemId: string;
}

/** How an item use resolved, plus the updated roster. */
export interface ResolvedItemUse {
  /** The item that was consumed. */
  item: BattleItemView;
  /** Acting combatant (item owner). */
  actor: Combatant;
  /** Combatant the item was used on. */
  target: Combatant;
  /** HP restored by the item's on-use heal effect. */
  healed: number;
  /** Updated roster after the use. */
  combatants: Combatant[];
  battleId: string;
}

/** */
export interface SocialActionParams {
  battleId: string;
  action: BattleSocialAction;
  /** Acting (player-side) combatant. */
  actorId: string;
  /** Combatant the social action is aimed at. */
  targetId: string;
}

/** How a social action resolved (the calculators' output, surfaced). */
export interface ResolvedSocialAction {
  action: BattleSocialAction;
  /** Acting combatant. */
  actor: Combatant;
  /** Target combatant. */
  target: Combatant;
  /** Whether the check succeeded. */
  success: boolean;
  /** Human-readable result line (calculator narrative). */
  outcome: string;
  /** Surrender chance (surrender only, 0–90). */
  surrenderChance?: number;
  /** Whether surrender is viable (surrender only). */
  canSurrender?: boolean;
  /** Roster (unchanged by social actions). */
  combatants: Combatant[];
  battleId: string;
}
/**
 * Build a Combatant from an actor's persisted stats.
 * @param actorId - Actor/character id
 * @param name - Display name
 * @param stats - Six-ability stat block
 * @param level - Character level
 * @param hp - Current HP (also used as max)
 * @param ac - Armor class
 * @param isNpc - Whether this is an NPC/enemy combatant
 * @returns A fresh in-combat Combatant
 */
export function buildCombatant(
  actorId: string,
  name: string,
  stats: StatBlock,
  level: number,
  hp: number,
  ac: number,
  isNpc: boolean,
): Combatant {
  return initCombatant(actorId, name, stats, level, hp, ac, isNpc,);
}

/** Raw persisted battles row. */
export interface BattleRow {
  id: string;
  chat_id: string;
  world_id: string | null;
  status: string;
  round: number;
  turn_index: number;
  combatants: string;
  log: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  ended_at: string | null;
  prose?: string | null;
}
