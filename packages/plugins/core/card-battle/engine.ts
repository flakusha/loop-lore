// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Card Battle Engine
 *
 * Deck management, card comparison logic, damage calculation,
 * battle state machine, and action modifier resolution.
 */

export { cardToString, initBattle, playBattleCard, } from "./battle";
export { calculateDamage, compareCards, } from "./combat";
export { createDeck, discardCards, drawCards, initDeckState, shuffleDeck, } from "./deck";
