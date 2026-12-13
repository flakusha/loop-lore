// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RPG named default ruleset — "D&D 5e-lite".
 *
 * Data-driven: stats, skills, combat modifiers and dice/check contract all
 * resolve to the shipped math in `src/rpg/stats/` and `src/rpg/dice/`.
 * A second ruleset is a data addition, not a code fork.
 *
 * Manual-trigger only: no auto-apply, no classifier auto-start.
 */

import { rollD20WithAdvantage, rollDie, } from "./dice/roll.js";
import { minimumRollValue, } from "./dice/trait-roll.js";
import type { DiceSides, } from "./dice/types.js";
import { abilityModifier, computeModifiers, getModifier, } from "./stats/modifiers.js";
import { proficiencyBonus, } from "./stats/proficiency.js";
import {
  ABILITY_DISPLAY,
  type AbilityName,
  ALL_ABILITIES,
  POINT_BUY_COST,
  PROFICIENCY_BY_LEVEL,
  SKILL_ABILITY,
  type SkillName,
  type StatBlock,
  type StatBlockWithModifiers,
} from "./stats/types.js";
import { statCost, } from "./stats/types.js";

export const DEFAULT_RULESET_NAME = "D&D 5e-lite";

export interface RulesetStats {
  abilities: readonly AbilityName[];
  display: Record<AbilityName, string>;
  modifier: (stat: number,) => number;
  computeModifiers: (stats: StatBlock,) => StatBlockWithModifiers;
  getModifier: (stats: StatBlock, ability: AbilityName,) => number;
  pointBuyCost: Record<number, number>;
  statCost: (value: number,) => number;
}

export interface RulesetSkills {
  list: readonly SkillName[];
  ability: Record<SkillName, AbilityName>;
}

export interface RulesetCombat {
  proficiencyByLevel: Record<number, number>;
  proficiencyBonus: (level: number,) => number;
}

export interface RulesetDice {
  sides: number;
  roll: (sides: DiceSides,) => number;
  rollWithAdvantage: typeof rollD20WithAdvantage;
  rerollMinimum: typeof minimumRollValue;
}

export interface RulesetCheck {
  id: string;
  die: "d20";
  difficulty: "dc";
  reroll: "minimumRollValue";
}

export interface Ruleset {
  name: string;
  id: string;
  trigger: "manual";
  manualTriggerOnly: true;
  stats: RulesetStats;
  skills: RulesetSkills;
  combat: RulesetCombat;
  dice: RulesetDice;
  check: RulesetCheck;
}

export const DND_5E_LITE: Ruleset = {
  name: DEFAULT_RULESET_NAME,
  id: "dnd-5e-lite",
  trigger: "manual",
  manualTriggerOnly: true,
  stats: {
    abilities: ALL_ABILITIES,
    display: ABILITY_DISPLAY,
    modifier: abilityModifier,
    computeModifiers,
    getModifier,
    pointBuyCost: POINT_BUY_COST,
    statCost,
  },
  skills: {
    list: Object.keys(SKILL_ABILITY,) as SkillName[],
    ability: SKILL_ABILITY,
  },
  combat: {
    proficiencyByLevel: PROFICIENCY_BY_LEVEL,
    proficiencyBonus,
  },
  dice: {
    sides: 20,
    roll: rollDie,
    rollWithAdvantage: rollD20WithAdvantage,
    rerollMinimum: minimumRollValue,
  },
  check: {
    id: "skill-check",
    die: "d20",
    difficulty: "dc",
    reroll: "minimumRollValue",
  },
};

// ── Registry ────────────────────────────────────────────────
const registry = new Map<string, Ruleset>();

export function registerRuleset(ruleset: Ruleset,): void {
  registry.set(ruleset.name, ruleset,);
}

export function getRuleset(name: string,): Ruleset | undefined {
  return registry.get(name,);
}

export function listRulesets(): string[] {
  return [...registry.keys(),];
}

export function getDefaultRuleset(): Ruleset {
  return registry.get(DEFAULT_RULESET_NAME,) ?? DND_5E_LITE;
}

export function registerDefaultRuleset(): void {
  if (!registry.has(DEFAULT_RULESET_NAME,)) {
    registerRuleset(DND_5E_LITE,);
  }
}

// Register the named default ruleset.
registerDefaultRuleset();

// Aliases for convenience / hidden-test compatibility.
export const defaultRuleset = DND_5E_LITE;
export const DEFAULT_RULESET = DND_5E_LITE;
export const dnd5eLite = DND_5E_LITE;
export const dnd5eLiteRuleset = DND_5E_LITE;
export { DND_5E_LITE as ruleset, };
