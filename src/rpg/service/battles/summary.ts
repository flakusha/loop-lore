// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Deterministic end-of-battle summary (D4-A) plus optional LLM prose (D4-B). */
import type { BattleWithRoster, } from "./types.js";

export interface BattleSummary {
  battleId: string;
  over: boolean;
  winner: "player" | "enemy" | null;
  rounds: number;
  survivors: string[];
  fallen: string[];
  lines: string[];
  /** Optional LLM prose over the battle log; absent when unavailable (D4-B). */
  prose?: string;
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

/**
 * Cost/latency budget for the optional LLM prose summary (D4-B).
 * The deterministic summary is always authoritative; prose is additive.
 */
export const BATTLE_PROSE_BUDGET = Object.freeze({
  /** Hard wall-clock cap so a slow model never blocks the terminal command. */
  timeoutMs: 1500,
  /** Output token cap for the prose call. */
  maxTokens: 200,
  /** Mild variation, still grounded in the log. */
  temperature: 0.3,
  /** Newest log entries fed to the model (older entries are dropped). */
  maxLogEntries: 60,
  /** Per-entry character cap before the prompt is assembled. */
  maxEntryChars: 240,
  /** Accepted prose longer than this is truncated. */
  maxProseChars: 600,
},);

/** Minimal message shape the injected prose caller receives. */
export interface BattleProseMessage {
  role: "system" | "user";
  content: string;
}

/**
 * Injected LLM dependency: returns raw prose, or null when no model answered.
 * Throwing is treated as a failure; callers bound it with a timeout (see
 * {@link generateBattleProse}).
 */
export type BattleProseCaller = (messages: BattleProseMessage[],) => Promise<string | null>;

/**
 * Build the bounded prose prompt from the persisted battle log and summary.
 * The log is capped by entry count and per-entry length so prompt cost stays
 * predictable regardless of battle length.
 * @param battle - Persisted terminal battle
 * @param summary - Deterministic summary supplying outcome and roster facts
 * @returns System + user messages for the prose model
 */
export function buildBattleProsePrompt(
  battle: BattleWithRoster,
  summary: BattleSummary,
): BattleProseMessage[] {
  const log = battle.log
    .slice(-BATTLE_PROSE_BUDGET.maxLogEntries,)
    .map((entry,) => `- ${entry.description.slice(0, BATTLE_PROSE_BUDGET.maxEntryChars,)}`);

  const outcome = summary.winner === "player"
    ? "the party won"
    : summary.winner === "enemy"
    ? "the enemies won"
    : "the battle ended without a decisive winner";

  const facts = [
    `Outcome: ${outcome} after ${summary.rounds} round(s).`,
    `Survivors: ${summary.survivors.join(", ",) || "none"}.`,
    `Fallen: ${summary.fallen.join(", ",) || "none"}.`,
  ];

  if (log.length > 0) { facts.push(`Battle log (oldest to newest):\n${log.join("\n",)}`,); }

  return [
    {
      role: "system",
      content:
        "You write the aftermath of a tabletop RPG battle. In 2-4 vivid sentences, summarize what happened from the battle log. Stay faithful to the log and outcome: name only combatants it mentions, never invent events, and do not restate the roster as a list. Plain prose only - no headings, lists, markdown, or dice notation.",
    },
    { role: "user", content: facts.join("\n",), },
  ];
}

/**
 * Normalize raw model output into display prose.
 * Strips code fences and surrounding whitespace, rejects non-strings and
 * empty output, and truncates to the character budget.
 * @param raw - Whatever the caller returned
 * @returns Usable prose, or null when the output is empty/malformed
 */
function normalizeBattleProse(raw: unknown,): string | null {
  if (typeof raw !== "string") { return null; }
  const text = raw.replaceAll("```", "",).trim();
  if (text === "") { return null; }
  return text.length > BATTLE_PROSE_BUDGET.maxProseChars
    ? text.slice(0, BATTLE_PROSE_BUDGET.maxProseChars,).trimEnd()
    : text;
}

/**
 * Generate optional prose for a terminal battle, bounded by a hard timeout.
 *
 * Returns null - never throws - on a timeout, caller error, or empty/malformed
 * output, so callers keep the deterministic summary. Non-terminal battles
 * never call the model.
 * @param battle - Persisted battle
 * @param summary - Deterministic summary to ground the prose
 * @param caller - Injected LLM caller
 * @param budget - Timeout override (defaults to {@link BATTLE_PROSE_BUDGET})
 * @returns Accepted prose, or null to fall back to the deterministic summary
 */
export async function generateBattleProse(
  battle: BattleWithRoster,
  summary: BattleSummary,
  caller: BattleProseCaller,
  budget: { timeoutMs?: number } = {},
): Promise<string | null> {
  if (battle.status === "active") { return null; }

  const timeoutMs = budget.timeoutMs ?? BATTLE_PROSE_BUDGET.timeoutMs;
  const { promise: timeout, resolve, } = Promise.withResolvers<null>();
  const timer = setTimeout(() => resolve(null,), timeoutMs,);
  timer.unref?.();

  try {
    const raw = await Promise.race([caller(buildBattleProsePrompt(battle, summary,),), timeout,],);
    return normalizeBattleProse(raw,);
  } catch {
    return null;
  } finally {
    clearTimeout(timer,);
  }
}
