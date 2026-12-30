// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Dice Module — Barrel exports (used by plugin.ts manifest)
 */

export { isRollCommand, parseDiceNotation, parseTextCommand, rollDice, rollExpression, } from "./engine";
export { handleRoll, } from "./routes";
export type { DiceError, DiceOutcome, DiceParseResult, DiceRollResult, RollTextCommand, } from "./types";
