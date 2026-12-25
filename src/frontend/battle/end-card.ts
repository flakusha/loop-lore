// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * End-of-battle card (D4-A) with optional persisted prose (D4-B) and a
 * collapsible full-log reveal (D4-C).
 *
 * Renders the deterministic summary lines plus any persisted prose as plain
 * DOM nodes via `textContent` (no markdown). The complete battle log is folded
 * into a native `<details>` disclosure so the terminal panel does not repeat an
 * always-visible log; entries reuse the live log renderer (safe text, damage
 * chips, roll chips).
 */
import { renderBattleLog, } from "./battle-log.js";
import type { BattleLogEntryView, BattleSummaryView, } from "./commands.js";

/**
 * @param summary - Deterministic terminal battle summary
 * @param log - The battle's complete history (revealed on expand; omitted when empty)
 * @returns The end-card element
 */
export function renderBattleEndCard(
  summary: BattleSummaryView,
  log: BattleLogEntryView[] = [],
): HTMLElement {
  const card = document.createElement("section",);
  card.className = "battle-end-card";
  card.dataset.testid = "battle-end-card";
  card.setAttribute("aria-label", "Battle summary",);

  for (const line of summary.lines) {
    const row = document.createElement("p",);
    row.className = "battle-end-card-line";
    row.textContent = line.replaceAll("**", "",);
    card.append(row,);
  }

  if (summary.prose) {
    const prose = document.createElement("p",);
    prose.className = "battle-end-card-prose";
    prose.textContent = summary.prose;
    card.append(prose,);
  }

  const logEl = renderBattleLog(log, summary.battleId,);
  if (logEl) {
    const details = document.createElement("details",);
    details.className = "battle-end-card-log";
    details.dataset.testid = "battle-end-card-log";
    const toggle = document.createElement("summary",);
    toggle.className = "battle-end-card-log-toggle";
    toggle.textContent = `Battle log (${log.length})`;
    details.append(toggle, logEl,);
    card.append(details,);
  }

  return card;
}
