// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 261 — cohesive single-purpose dice command (parser + roller + formatter + registration)

// src/assistant/commands/dice.ts
//
// Dice rolling utility — parses NdS±M notation (plus adv/dis/x flags) and rolls dice.
//
// Supported formats:
//   2d6     → roll 2 six-sided dice
//   1d20+5  → roll 1 twenty-sided die, add 5
//   4d6-2   → roll 4 six-sided dice, subtract 2
//   d20     → shorthand for 1d20
//   1d20 adv / dis → roll two sets, keep the higher/lower total
//   1d20 x  → explode: every max face rerolls and adds (capped at 2×count)
//
// Returns individual rolls + total for display. The result is persisted as a
// System chat message (routes/messages/command.ts), so prompt history replays
// it as a <system_event> transcript entry — the model sees the roll.

import { getLogger, type Logger, } from "../../logger";
import { DICE_EXTENDED, } from "../../regex/dice";
import { checkCommandMechanic, RpgMechanic, } from "../../rpg/service/world-gate";
import { parseIntOr, } from "../../utils/parse-number";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageDescriptor, } from "./registry";

/**
 * Lazy logger — only resolved when first used (avoids crash when logger not initialized in tests).
 * @returns a child logger namespaced for the `dice` module.
 */
const getLog = (): Logger => getLogger().child({ module: "dice", },);

/** Result of a single die roll */
export interface DieRoll {
  /** Number on the die face */
  value: number;
}

/** Complete dice roll result */
export interface DiceResult {
  /** Number of dice rolled (N in NdS) */
  count: number;
  /** Sides per die (S in NdS) */
  sides: number;
  /** Modifier added/subtracted (M in NdS±M) */
  modifier: number;
  /** Individual die results (the kept set when adv/dis is used) */
  rolls: DieRoll[];
  /** Sum of all rolls + modifier */
  total: number;
  /** The original notation string (e.g., "2d6+3") */
  notation: string;
  /** Roll modifier flag parsed from the input, when present */
  flag: RollFlag | null;
  /** The discarded sibling set totals when adv/dis kept one of two sets */
  discardedTotal: number | null;
}

/** Extended roll flags from DICE_EXTENDED (adv | dis | x) */
export type RollFlag = "adv" | "dis" | "x";

/** Injectable randomness so tests are deterministic. */
export interface RollOptions {
  rng?: () => number;
}

/** Parsed dice notation components */
interface DiceNotation {
  count: number;
  sides: number;
  modifier: number;
  notation: string;
}

/**
 * Parse dice notation (NdS±M).
 * @param notation - Dice notation string (e.g., "2d6+3", "d20", "4d6-2")
 * @returns Parsed components, or null if invalid
 */
export function parseDiceNotation(notation: string,): DiceNotation | null {
  const trimmed = notation.trim().toLowerCase();
  // Match: optional count + d + sides + optional ±modifier
  const match = /^(\d+)?d(\d+)([+-]\d+)?$/.exec(trimmed,);
  if (!match) { return null; }

  const count = match[1] ? parseIntOr(match[1], 1,) : 1;
  const sides = parseIntOr(match[2]!, 0,);
  const modifier = match[3] ? parseIntOr(match[3], 0,) : 0;

  if (count < 1 || count > 100 || sides < 1 || sides > 1000) { return null; }

  return { count, sides, modifier, notation: trimmed, };
}

/**
 * Roll a single die with the given number of sides.
 * @param sides - Number of sides on the die
 * @param opts - Injectable rng seam (defaults to Math.random)
 * @returns Random value between 1 and sides (inclusive)
 */
export function rollDie(sides: number, opts: RollOptions = {},): number {
  const rng = opts.rng ?? Math.random;
  return Math.floor(rng() * sides,) + 1;
}

/** Roll `count` dice and return the kept values plus their sum. */
function rollSet(
  count: number,
  sides: number,
  rng: () => number,
): { rolls: DieRoll[]; sum: number } {
  const rolls: DieRoll[] = [];
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const value = rollDie(sides, { rng, },);
    rolls.push({ value, },);
    sum += value;
  }

  return { rolls, sum, };
}

/** Explode rule: every die showing max rerolls and adds, capped at count*2 extra rolls. */
function explode(rolls: DieRoll[], sides: number, rng: () => number,): DieRoll[] {
  const cap = rolls.length * 2;
  const out = [...rolls,];
  let extra = 0;
  for (let i = 0; i < out.length && extra < cap; i++) {
    while (out[i]!.value === sides && extra < cap) {
      out.push({ value: rollDie(sides, { rng, },), },);
      extra += 1;
    }
  }

  return out;
}

/**
 * Roll dice described by a notation string, with an optional adv/dis/x flag.
 * @param notation - Dice notation string (e.g., "2d6+3", "d20")
 * @param opts - Injectable rng seam (defaults to Math.random)
 * @returns Complete roll result, or null if notation is invalid
 */
export function rollDice(notation: string, opts: RollOptions = {},): DiceResult | null {
  // DICE_EXTENDED carries the adv/dis/x flags — strip them before the
  // numeric-core parse so "1d20 dis" resolves to notation "1d20" + flag.
  const extended = DICE_EXTENDED.exec(notation.trim().toLowerCase(),);
  const coreNotation = extended?.[0].replace(/(?:\s+(?:adv|dis|x))+$/g, "",).trim() ?? notation;
  const parsed = parseDiceNotation(coreNotation,);
  if (!parsed) { return null; }
  const rng = opts.rng ?? Math.random;

  const flag: RollFlag | null = extended?.[4] === "adv" || extended?.[4] === "dis"
    ? extended[4]
    : (extended?.[5] === "x" ? "x" : null);

  let rolls: DieRoll[];
  let discardedTotal: number | null = null;
  if (flag === "adv" || flag === "dis") {
    const a = rollSet(parsed.count, parsed.sides, rng,);
    const b = rollSet(parsed.count, parsed.sides, rng,);
    const keepHigher = flag === "adv" ? a.sum >= b.sum : a.sum <= b.sum;
    rolls = keepHigher ? a.rolls : b.rolls;
    discardedTotal = (keepHigher ? b.sum : a.sum) + parsed.modifier;
  } else {
    rolls = rollSet(parsed.count, parsed.sides, rng,).rolls;
    if (flag === "x") { rolls = explode(rolls, parsed.sides, rng,); }
  }

  const sum = rolls.reduce((acc, r,) => acc + r.value, 0,);
  const total = sum + parsed.modifier;

  getLog().info("Dice rolled", {
    notation: parsed.notation,
    count: parsed.count,
    sides: parsed.sides,
    modifier: parsed.modifier,
    flag,
    rolls: Array.from(rolls, (r,) => r.value,),
    total,
  },);

  return {
    count: parsed.count,
    sides: parsed.sides,
    modifier: parsed.modifier,
    rolls,
    total,
    notation: parsed.notation,
    flag,
    discardedTotal,
  };
}

/** Flag labels for the roll line, keyed by the parsed roll flag. */
const ROLL_FLAG_KEYS: Record<RollFlag, string> = {
  adv: "assistant.roll.flagAdvantage",
  dis: "assistant.roll.flagDisadvantage",
  x: "assistant.roll.flagExploded",
};

/**
 * Describe a dice result as a readable roll line.
 * @param result - Roll result from rollDice()
 * @returns The line's catalog descriptor (e.g. "🎲 2d6+3: [4, 5] + 3 = **12**")
 */
export function formatDiceResult(result: DiceResult,): SystemMessageDescriptor {
  const rollValues = Array.from(result.rolls, (r,) => r.value,).join(", ",);
  const modifierStr = result.modifier > 0
    ? ` + ${result.modifier}`
    : (result.modifier < 0
      ? ` - ${Math.abs(result.modifier,)}`
      : "");

  return msg("assistant.roll.result", {
    diceDesc: `${result.count}d${result.sides}${modifierStr}`,
    flag: result.flag === null ? "" : msg(ROLL_FLAG_KEYS[result.flag],),
    rollValues,
    modifierStr,
    total: result.total,
    discarded: result.discardedTotal === null
      ? ""
      : msg("assistant.roll.otherSet", { total: result.discardedTotal, },),
  },);
}

/**
 * Handle the /roll or /dice command.
 * @param args - Command arguments (e.g., ["2d6+3"], ["d20", "adv"], ["2d6", "x"])
 * @param opts - Injectable rng seam (defaults to Math.random)
 * @returns The reply's catalog descriptor
 */
export function handleRollCommand(args: string[], opts: RollOptions = {},): SystemMessageDescriptor {
  const notation = args[0];
  if (!notation) {
    return msg("assistant.roll.usage",);
  }

  const flagArg = args[1];
  const input = flagArg === "adv" || flagArg === "dis" || flagArg === "x"
    ? `${notation} ${flagArg}`
    : notation;

  const result = rollDice(input, opts,);
  if (!result) {
    return msg("assistant.roll.invalid", { notation, },);
  }

  return formatDiceResult(result,);
}

registerCommand("roll", async (args, ctx,): Promise<CommandResult> => {
  const denial = await checkCommandMechanic(ctx.db, ctx.activeChat?.worldId, RpgMechanic.Dice,);
  if (denial) { return { systemMessage: denial, handled: true, }; }
  return sys(handleRollCommand(args,),);
}, { capabilities: ["read-world",], },);

registerCommand("dice", async (args, ctx,): Promise<CommandResult> => {
  const denial = await checkCommandMechanic(ctx.db, ctx.activeChat?.worldId, RpgMechanic.Dice,);
  if (denial) { return { systemMessage: denial, handled: true, }; }
  return sys(handleRollCommand(args,),);
}, { capabilities: ["read-world",], },);
