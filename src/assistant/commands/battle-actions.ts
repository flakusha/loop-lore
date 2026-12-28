// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/battle use` + `/battle social` subcommand handlers.
 *
 * Split from `battle.ts` (which dispatches into these) so each file stays
 * under the 250L gate. Both handlers act through the battles service the
 * same way `/attack` and `/heal` do: the acting combatant is the first
 * player-side roster entry (the calling user is the commander), and the
 * result flows back to the panel as a `battle-updated` action payload.
 *
 * Note: the slash-command parser splits on whitespace without quote
 * awareness, so quoted multi-word names arrive as separate args; needles are
 * re-joined and de-quoted here before loose matching.
 */

import {
  type BattleItemView,
  type BattleWithRoster,
  findUsableItem,
  getActiveBattle,
  getBattle,
  listUsableBattleItems,
  parseSocialAction,
  performSocialAction,
  useBattleItem,
} from "../../rpg/service/battles";
import {
  actingCombatant,
  findCombatant,
  formatBattle,
  loadBattleEnvironment,
  serializeBattle,
} from "./battle-utils";
import { sys, } from "./i18n/system-message";
import type { CommandContext, CommandResult, } from "./registry";

/**
 * Split `/battle use` args into an item needle and an optional target needle
 * by greedily matching leading args against the actor's usable items.
 * @param items - The actor's battle-usable items
 * @param args - Raw command args after `use`
 * @returns The matched item + remaining target needle, or null when nothing matches
 */
export function splitItemArgs(
  items: BattleItemView[],
  args: string[],
): { item: BattleItemView; targetArgs: string[] } | null {
  for (let take = 1; take <= args.length; take++) {
    const needle = dequote(args.slice(0, take,).join(" ",),);
    const item = findUsableItem(items, needle,);
    if (item) { return { item, targetArgs: args.slice(take,), }; }
  }

  return null;
}

/**
 * Strip argument-quoting double quotes from a re-joined needle.
 * @param raw - Joined raw args
 */
function dequote(raw: string,): string {
  return raw.replaceAll('"', "",).trim();
}

/**
 * Handle `/battle use <item> [target]` — consume a battle-usable item.
 * @param args - Args after the `use` subcommand
 * @param ctx - Command context
 * @returns the command result, carrying a system message on failure rather than throwing
 */
export async function handleBattleUse(args: string[], ctx: CommandContext,): Promise<CommandResult> {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.battle.use.noDatabase",);
  }

  const active = await getActiveBattle({ database: db, }, ctx.chatId,);
  if (!active) {
    return sys("assistant.battle.use.noEncounter",);
  }

  const actor = actingCombatant(active,);
  if (!actor) {
    return sys("assistant.battle.use.emptyRoster",);
  }

  const items = await listUsableBattleItems({ database: db, }, actor.id,);
  if (items.length === 0) {
    return sys("assistant.battle.use.noItems", { name: actor.name, },);
  }

  const split = splitItemArgs(items, args,);
  if (!split) {
    return sys("assistant.battle.use.usage", { items: items.map((i,) => i.name).join(", ",), },);
  }

  const targetArg = dequote(split.targetArgs.join(" ",),);
  const target = targetArg ? findCombatant(active.combatants, targetArg,) : actor;
  if (!target) {
    return sys("assistant.battle.use.noTarget", { target: targetArg, },);
  }

  try {
    const result = await useBattleItem({ database: db, }, {
      battleId: active.id,
      actorId: actor.id,
      targetId: target.id,
      itemId: split.item.id,
    },);

    const battleAfter: BattleWithRoster = await getBattle({ database: db, }, active.id,) ??
      { ...active, combatants: result.combatants, };

    const itemsAfter = await listUsableBattleItems({ database: db, }, actor.id,);
    return sys("assistant.battle.used", {
      actor: result.actor.name,
      item: result.item.name,
      target: result.target.name,
      healed: result.healed,
      panel: formatBattle(battleAfter,),
    }, {
      action: "battle-updated",
      actionPayload: {
        battleId: active.id,
        battle: serializeBattle(battleAfter, itemsAfter, await loadBattleEnvironment(db, active.worldId,),),
      },
    },);
  } catch (error) {
    return sys("assistant.battle.use.failed", { error: error instanceof Error ? error.message : "Unknown error", },);
  }
}

/**
 * Handle `/battle social <intimidate|taunt|negotiate|surrender> <target>`.
 * @param args - Args after the `social` subcommand
 * @param ctx - Command context
 * @returns the command result for the social action taken against the target
 */
export async function handleBattleSocial(
  args: string[],
  ctx: CommandContext,
): Promise<CommandResult> {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.battle.social.noDatabase",);
  }

  const verb = parseSocialAction(args[0],);
  if (!verb) {
    return sys("assistant.battle.social.usage",);
  }

  const targetArg = dequote(args.slice(1,).join(" ",),);
  if (!targetArg) {
    return sys("assistant.battle.social.needsTarget", { verb, },);
  }

  const active = await getActiveBattle({ database: db, }, ctx.chatId,);
  if (!active) {
    return sys("assistant.battle.social.noEncounter",);
  }

  const actor = actingCombatant(active,);
  if (!actor) {
    return sys("assistant.battle.social.emptyRoster",);
  }

  const target = findCombatant(active.combatants, targetArg,);
  if (!target) {
    return sys("assistant.battle.social.noTarget", { target: targetArg, },);
  }

  if (target.id === actor.id) {
    return sys("assistant.battle.social.selfTarget",);
  }

  try {
    const result = await performSocialAction({ database: db, }, {
      battleId: active.id,
      action: verb,
      actorId: actor.id,
      targetId: target.id,
    },);

    // Re-read: serializing `active` would drop the entry just persisted
    // (and with it any social skill-check roll) — the panel would never see it.
    const battleAfter: BattleWithRoster = await getBattle({ database: db, }, active.id,) ??
      { ...active, combatants: result.combatants, };

    return sys("assistant.battle.socialAction", {
      verb,
      actor: result.actor.name,
      target: result.target.name,
      outcome: result.outcome,
      panel: formatBattle(battleAfter,),
    }, {
      action: "battle-updated",
      actionPayload: {
        battleId: active.id,
        battle: serializeBattle(
          battleAfter,
          await listUsableBattleItems({ database: db, }, actor.id,),
          await loadBattleEnvironment(db, active.worldId,),
        ),
      },
    },);
  } catch (error) {
    return sys("assistant.battle.social.failed", { error: error instanceof Error ? error.message : "Unknown error", },);
  }
}
