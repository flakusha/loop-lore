// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /attack — resolve an attack against a combatant in the active battle.
 *
 *   /attack <target> [damageDice] [damageSides] [str|dex]
 *
 *   /attack Orc            — 1d6 flat physical melee (STR) vs Orc
 *   /attack Orc 2 8        — 2d8 physical melee (STR) vs Orc
 *   /attack Orc 1 6 dex    — 1d6 physical melee (DEX) vs Orc
 *
 * Requires an active battle (see /battle start). The attacking combatant is
 * the command's caller; the target is resolved by name/id from the roster.
 *
 * D3-A: no separate sneak-attack path — an opening strike is a regular
 * `/attack` inside a battle the owner starts first (advantage via the
 * normal attack roll, then the battle proceeds).
 */
import { ChatParticipantRole, } from "../../db/enums";
import type { DiceSides, } from "../../rpg/dice";
import {
  getActiveBattle,
  getBattle,
  performAttack,
} from "../../rpg/service/battles";
import { checkCommandMechanic, RpgMechanic, } from "../../rpg/service/world-gate";
import { parseIntOr, } from "../../utils/parse-number";
import {
  findCombatant,
  formatBattle,
  formatRosterNames,
  loadBattlePanelPayload,
} from "./battle-utils";
import { type CommandResult, registerCommand, } from "./registry";

const VALID_SIDES = new Set<DiceSides>([4, 6, 8, 10, 12, 20, 100,],);

registerCommand("attack", async (args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return { systemMessage: "**Attack unavailable:** command context missing database.", handled: true, };
  }

  const userId = ctx.userId;
  if (!userId) {
    return { systemMessage: "**Attack unavailable:** missing user context.", handled: true, };
  }

  const denial = await checkCommandMechanic(db, ctx.activeChat?.worldId, RpgMechanic.Combat,);
  if (denial) { return { systemMessage: denial, handled: true, }; }

  const targetArg = (args[0] ?? "").trim();
  if (!targetArg) {
    return { systemMessage: "Usage: `/attack <target> [damageDice] [damageSides] [str|dex]`", handled: true, };
  }

  const active = await getActiveBattle({ database: db, }, ctx.chatId,);
  if (!active) {
    return {
      systemMessage: "**Attack:** no active battle in this chat. Start one with `/battle start`.",
      handled: true,
    };
  }

  // The caller attacks as a command-side commander — pick the first player
  // combatant as the attack source (the caller isn't a roster combatant).
  const attacker = active.combatants.find((c,) => !c.isNpc) ??
    active.combatants[0];

  if (!attacker) {
    return {
      systemMessage: "**Attack:** this battle has no combatants to act with.",
      handled: true,
    };
  }

  const target = findCombatant(active.combatants, targetArg,);
  if (!target) {
    const names = formatRosterNames(active.combatants,);
    return {
      systemMessage: `**Attack:** target "${targetArg}" not found. Roster: ${names}`,
      handled: true,
    };
  }

  if (target.hp <= 0) {
    return { systemMessage: `**Attack:** ${target.name} is already defeated.`, handled: true, };
  }

  const damageDice = parsePositiveInt(args[1],) ?? 1;
  const damageSides = parseSides(args[2],);
  const ability = args[3]?.toLowerCase() === "dex" ? "dex" : "str";

  try {
    const result = await performAttack({
      database: db,
    }, {
      battleId: active.id,
      attackerId: attacker.id,
      targetId: target.id,
      attackAbility: ability,
      damageDice,
      damageSides,
      damageType: "physical",
    },);

    const updatedBattle = { ...active, combatants: result.combatants, };
    const persisted = (await getBattle({ database: db, }, active.id,)) ?? updatedBattle;
    const panel = await loadBattlePanelPayload(db, persisted, { config: ctx.config, userId, },);
    const lines = [result.attack.narration, "", formatBattle(updatedBattle,),];

    if (result.over && panel.summary) {
      lines.push("", ...panel.summary.lines,);
      if (panel.summary.prose) { lines.push("", panel.summary.prose,); }
    }

    return {
      systemMessage: lines.join("\n",),
      action: "battle-updated",
      actionPayload: { battleId: active.id, over: result.over, winner: result.winner, ...panel, },
      handled: true,
    };
  } catch (error) {
    return {
      systemMessage: `**Attack failed:** ${error instanceof Error ? error.message : "Unknown error"}`,
      handled: true,
    };
  }
}, { requiredRole: ChatParticipantRole.Owner, capabilities: ["write-world", "irreversible",], },);

/**
 * Parse a positive integer, or null when absent/invalid.
 * @param raw
 * @returns string
 */
function parsePositiveInt(raw: string | undefined,): number | null {
  if (!raw) { return null; }
  const n = parseIntOr(raw, 0,);
  return n > 0 ? n : null;
}

/**
 * Parse a dice side count; defaults to 6 (d6).
 * @param raw
 * @returns void
 */
function parseSides(raw: string | undefined,): DiceSides {
  if (!raw) { return 6; }
  const n = parseIntOr(raw, 6,);
  return VALID_SIDES.has(n as DiceSides,) ? (n as DiceSides) : 6;
}
