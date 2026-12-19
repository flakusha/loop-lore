// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic end-of-battle card (D4-A).
 *
 * Renders the persisted battle summary as plain DOM nodes (no markdown, no
 * LLM prose). VN result overlay animation stays deferred to D4-C.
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

  return card;
}
