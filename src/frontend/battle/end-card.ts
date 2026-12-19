// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * End-of-battle card (D4-A) with optional persisted prose (D4-B).
 *
 * Renders the deterministic summary lines plus any persisted prose as plain
 * DOM nodes via `textContent` (no markdown). VN result overlay animation
 * stays deferred to D4-C.
 */
import type { BattleSummaryView, } from "./commands.js";

/**
 * @param summary - Deterministic terminal battle summary
 * @returns The end-card element
 */
export function renderBattleEndCard(summary: BattleSummaryView,): HTMLElement {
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

  return card;
}
