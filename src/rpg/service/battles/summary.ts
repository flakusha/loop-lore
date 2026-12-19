// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Deterministic end-of-battle summary (D4-A fast track). */
import type { BattleWithRoster, } from "./types.js";

export interface BattleSummary {
  battleId: string;
  over: boolean;
  winner: "player" | "enemy" | null;
  rounds: number;
  survivors: string[];
  fallen: string[];
  lines: string[];
}

/**
 * Infer the winning side from a persisted completed battle roster.
 * @param battle - Persisted battle state
 * @returns "player"/"enemy" for a decisive completed battle, otherwise null
 */
export function inferBattleWinner(battle: BattleWithRoster,): "player" | "enemy" | null {
  if (battle.status !== "completed") { return null; }
  const enemies = battle.combatants.filter((c,) => c.isNpc);
  const players = battle.combatants.filter((c,) => !c.isNpc);
  if (enemies.length === 0 || players.length === 0) { return null; }
  if (enemies.every((c,) => c.hp <= 0)) { return "player"; }
  if (players.every((c,) => c.hp <= 0)) { return "enemy"; }
  return null;
}

/**
 * @param battle - Persisted battle state
 * @param winner - Winning side, or null for abandoned/ongoing battles
 * @returns Deterministic summary payload
 */
export function buildBattleSummary(battle: BattleWithRoster, winner: "player" | "enemy" | null,): BattleSummary {
  const survivors: string[] = [];
  const fallen: string[] = [];
  for (const c of battle.combatants) {
    if (c.hp > 0) { survivors.push(c.name,); }
    else { fallen.push(c.name,); }
  }

  const side = winner === "enemy" ? "the enemies" : winner === "player" ? "the party" : null;
  const headline = battle.status === "completed" && side ? `**Combat over - ${side} win!**` : "**Battle ended.**";
  const lines = [
    headline,
    `Rounds: ${battle.round} - Combatants: ${battle.combatants.length} - Survivors: ${survivors.length}`,
    ...(fallen.length > 0 ? [`Fallen: ${fallen.join(", ",)}`,] : []),
  ];

  return {
    battleId: battle.id,
    over: battle.status !== "active",
    winner,
    rounds: battle.round,
    survivors,
    fallen,
    lines,
  };
}
