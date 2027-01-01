// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type AdvantageMode, type DiceRollResult, rollWithTraits, } from "../dice.js";
import { proficiencyBonus, } from "../stats.js";
import { type Combatant, } from "./types.js";

// ── Saving Throws ───────────────────────────────────────

/**
 * Make a saving throw.
 * @param combatant - The combatant making the save
 * @param ability - Which ability to save with
 * @param dc - Difficulty class to beat
 * @param advantage - Advantage mode
 * @returns {{ roll: DiceRollResult; total: number; success: boolean; abilityMod: number; }}
 */
export function makeSavingThrow(
  combatant: Combatant,
  ability: "str" | "dex" | "con" | "int" | "wis" | "cha",
  dc: number,
  advantage: AdvantageMode = "normal",
): {
  roll: DiceRollResult;
  total: number;
  success: boolean;
  abilityMod: number;
} {
  const profBonus = proficiencyBonus(combatant.level,);
  const { roll: traitRoll, resolved, } = rollWithTraits(
    combatant.stats,
    combatant.traits ?? [],
    { kind: "save", ability, },
    20,
    advantage,
  );

  const saveMod = resolved.abilityMod + profBonus;
  const roll: DiceRollResult = {
    ...traitRoll,
    modifier: saveMod,
    total: Math.max(1, traitRoll.rawTotal + saveMod,),
  };

  return {
    roll,
    total: roll.total,
    success: roll.total >= dc,
    abilityMod: resolved.abilityMod,
  };
}
