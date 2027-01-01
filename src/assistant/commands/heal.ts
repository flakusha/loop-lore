// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /heal — restore HP to a combatant in the active battle.
 *
 *   /heal <target> [amount]
 *
 *   /heal Orc        — heal Orc to full HP
 *   /heal Orc 10     — restore 10 HP to Orc
 *
 * Requires an active battle (see /battle start).
 */
import { ChatParticipantRole, } from "../../db/enums";
import {
  getActiveBattle,
  performHeal,
} from "../../rpg/service/battles";
import { parseIntOr, } from "../../utils/parse-number";
import { findCombatant, formatBattle, formatRosterNames, } from "./battle-utils";
import { sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";

registerCommand("heal", async (args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.heal.noDatabase",);
  }

  const userId = ctx.userId;
  if (!userId) {
    return sys("assistant.heal.noUser",);
  }

  const targetArg = (args[0] ?? "").trim();
  if (!targetArg) {
    return sys("assistant.heal.usage",);
  }

  const active = await getActiveBattle({ database: db, }, ctx.chatId,);
  if (!active) {
    return sys("assistant.heal.noBattle",);
  }

  const target = findCombatant(active.combatants, targetArg,);
  if (!target) {
    const names = formatRosterNames(active.combatants,);
    return sys("assistant.heal.targetNotFound", { target: targetArg, roster: names, },);
  }

  if (target.hp >= target.maxHp) {
    return sys("assistant.heal.atFullHp", { name: target.name, },);
  }

  // Default to a full heal when no amount is given.
  const amountArg = args[1];
  const amount = parseNonNegativeInt(amountArg,) ?? (target.maxHp - target.hp);
  if (amount === 0) {
    return sys("assistant.heal.amountPositive",);
  }

  try {
    const result = await performHeal({
      database: db,
    }, {
      battleId: active.id,
      targetId: target.id,
      amount,
    },);

    const updatedBattle = { ...active, combatants: result.combatants, };
    return sys(
      "assistant.heal.result",
      {
        name: result.combatant.name,
        healed: result.healed,
        hp: result.combatant.hp,
        maxHp: result.combatant.maxHp,
        panel: formatBattle(updatedBattle,),
      },
      { action: "battle-updated", actionPayload: { battleId: active.id, }, },
    );
  } catch (error) {
    return sys("assistant.heal.failed", { error: error instanceof Error ? error.message : "Unknown error", },);
  }
}, { requiredRole: ChatParticipantRole.Owner, capabilities: ["write-world",], },);

/**
 * Parse a non-negative integer, or null when absent/invalid.
 * @param raw
 * @returns string
 */
function parseNonNegativeInt(raw: string | undefined,): number | null {
  if (!raw) { return null; }
  const n = parseIntOr(raw, -1,);
  return n >= 0 ? n : null;
}
