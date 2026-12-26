// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle end representation for the TUI transcript: parse the persisted
 * summary message, render one grouped card, and render the full log rows for
 * the overlay. Pure string work over already-guarded payloads.
 */
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import type { BattleCardEntry, BattleLogEntryPayload, BattleSummaryPayload, } from "./battle-types";

/** Most log entries the overlay formats; older ones collapse to one row. */
export const BATTLE_LOG_ENTRY_CAP = 500;
/** Longest description kept per log entry before an ellipsis. */
export const BATTLE_LOG_DESCRIPTION_CAP = 500;

/** A persisted summary message split around its deterministic block. */
export interface ParsedBattleSummaryMessage {
  /** Narration/roster lines before the headline (terminal `/attack`). */
  prefix: string;
  headline: string;
  details: string[];
  /** Lines after the deterministic block (LLM prose). */
  trailing: string;
}

const HEADLINE = /^\*\*(Combat over - the (?:party|enemies) win!|Battle ended\.)\*\*$/;
const DETAIL = /^(?:Rounds: \d+ - Combatants: \d+ - Survivors: \d+|Fallen: .*)$/;

/**
 * Split a persisted battle system message into prefix, deterministic block and
 * trailing prose. Structural detection, never a throw: a message without the
 * headline returns null and renders exactly as before.
 * @param content - persisted system-message text
 * @returns the parsed parts, or null when no headline is present
 */
export function parseBattleSummaryMessage(content: string,): ParsedBattleSummaryMessage | null {
  const lines = content.split("\n",);
  const index = lines.findIndex((line,) => HEADLINE.test(line.trim(),));
  if (index < 0) { return null; }

  let cursor = index + 1;
  const details: string[] = [];
  while (cursor < lines.length && DETAIL.test(lines[cursor]!.trim(),)) {
    details.push(lines[cursor]!.trim(),);
    cursor++;
  }

  return {
    prefix: lines.slice(0, index,).join("\n",).trim(),
    headline: lines[index]!.trim(),
    details,
    trailing: lines.slice(cursor,).join("\n",).trim(),
  };
}

/** Rounds count in a persisted detail line, or 0 when the line is absent. */
function persistedRounds(details: readonly string[],): number {
  for (const detail of details) {
    const match = /^Rounds: (\d+)/.exec(detail,);
    if (match) { return Number(match[1],); }
  }

  return 0;
}

/** Outcome the persisted headline states, or null when it does not name one. */
function persistedWinner(headline: string,): BattleSummaryPayload["winner"] {
  if (headline.includes("the party win",)) { return "player"; }
  if (headline.includes("the enemies win",)) { return "enemy"; }
  return null;
}

/**
 * Rebuild a battle card from a persisted summary message: the row has the
 * metadata pointer but its live payload is gone (restart / older page). The
 * summary comes from the text; the log stays empty until the overlay fetches
 * it by battle id.
 * @param content - persisted system-message text
 * @param battleId - battle id from the metadata pointer
 * @returns the history entry, or null when the text is not a terminal summary
 */
export function historyBattleEntry(content: string, battleId: string,): BattleCardEntry | null {
  const parsed = parseBattleSummaryMessage(content,);
  if (!parsed) { return null; }

  const summary: BattleSummaryPayload = {
    battleId,
    over: true,
    winner: persistedWinner(parsed.headline,),
    rounds: persistedRounds(parsed.details,),
    survivors: [],
    fallen: [],
    lines: [parsed.headline, ...parsed.details,],
  };

  if (parsed.trailing) { summary.prose = parsed.trailing; }
  return { battleId, messageText: content, summary, log: [], createdAt: 0, fromHistory: true, };
}

/**
 * @param summary - deterministic terminal summary
 * @returns the outcome word the card and overlay title use
 */
export function battleOutcomeLabel(summary: BattleSummaryPayload,): string {
  if (!summary.over) { return "Battle in progress"; }
  if (summary.winner === "player") { return "Victory"; }
  if (summary.winner === "enemy") { return "Defeat"; }
  return "Battle over";
}

function outcomeGlyph(summary: BattleSummaryPayload,): string {
  if (summary.winner === "player") { return "⚔"; }
  if (summary.winner === "enemy") { return "☠"; }
  return "⚑";
}

function summaryLines(summary: BattleSummaryPayload,): string[] {
  if (summary.lines.length > 0) { return summary.lines; }
  const headline = summary.winner === "player"
    ? "**Combat over - the party win!**"
    : summary.winner === "enemy"
    ? "**Combat over - the enemies win!**"
    : "**Battle ended.**";

  return [headline,];
}

/**
 * Render the grouped end card for one remembered battle. Embedded newlines are
 * split by `wrapTaggedLines` at render time, so this stays one tagged string
 * per logical row.
 * @param entry - remembered terminal battle
 * @returns tagged card rows
 */
export function formatBattleCardRows(entry: BattleCardEntry,): string[] {
  const { summary, log, } = entry;
  const glyph = outcomeGlyph(summary,);
  // History cards rebuild rounds from the text and may not have one.
  const rounds = summary.rounds > 0
    ? ` · ${summary.rounds} round${summary.rounds === 1 ? "" : "s"}`
    : "";

  const rows = [
    `{magenta-fg}${glyph}{/magenta-fg} {bold}${battleOutcomeLabel(summary,)}{/bold}${rounds}`,
  ];

  for (const line of summaryLines(summary,)) {
    rows.push(`  ${escapeMarkup(line.replaceAll("**", "",),)}`,);
  }

  if (summary.prose) { rows.push(`  ${escapeMarkup(summary.prose,)}`,); }
  if (log.length > 0) {
    rows.push(`  {gray}[b] battle log (${log.length}){/gray}`,);
  } else if (entry.fromHistory) {
    // The log is not persisted; the overlay fetches it by battle id on open.
    rows.push("  {gray}[b] battle log{/gray}",);
  }

  return rows;
}

function formatLogEntry(entry: BattleLogEntryPayload,): string {
  const description = entry.description.length > BATTLE_LOG_DESCRIPTION_CAP
    ? `${entry.description.slice(0, BATTLE_LOG_DESCRIPTION_CAP,)}…`
    : entry.description;

  let row = `${glyph("bullet",)} [${escapeMarkup(entry.type,)}] ${escapeMarkup(description,)}`;
  if (entry.damage !== undefined) { row += ` [${entry.damage} dmg]`; }
  if (entry.roll) {
    const { natural, total, dc, hit, criticalMiss, } = entry.roll;
    row += ` [d20 ${natural} ${glyph("arrowRight",)} ${total} vs DC ${dc}${hit ? "" : " (miss)"}${
      criticalMiss ? " (crit miss)" : ""
    }]`;
  }

  return entry.critical ? `${row} [crit]` : row;
}

/**
 * Render the full battle log, newest entries kept when the cap is exceeded.
 * @param log - guarded log entries
 * @returns one tagged row per formatted entry, plus an omission row when capped
 */
export function formatBattleLogRows(log: readonly BattleLogEntryPayload[],): string[] {
  const shown = log.slice(-BATTLE_LOG_ENTRY_CAP,);
  const omitted = log.length - shown.length;
  const rows = shown.map(formatLogEntry,);
  if (omitted > 0) { rows.unshift(`{gray}… ${omitted} earlier entries not shown{/gray}`,); }
  return rows;
}
