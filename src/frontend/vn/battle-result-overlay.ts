// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN battle-result overlay (D4-C): a restrained result card over the VN stage
 * when a terminal battle summary arrives. Non-modal (the chat stays usable),
 * dismissible via its close control or Escape, with focus moved in on open and
 * restored on close. Entrance animation is CSS-only and disabled under
 * `prefers-reduced-motion`.
 */
import type { BattleSummaryView, } from "../battle/commands.js";
import { state, } from "./scene-renderer/state";
import { prefersReducedMotion, } from "./transition-engine";

/** Currently mounted overlay, if any. */
let overlayEl: HTMLElement | null = null;
/** Element focused before the overlay opened (restored on close). */
let previouslyFocused: HTMLElement | null = null;
/** Escape handler registered on the overlay (removed on close). */
let keyHandler: ((e: KeyboardEvent,) => void) | null = null;

/** Guarded focus read: the minimal fake DOMs used in tests omit activeElement. */
function activeElement(): HTMLElement | null {
  const doc = document as unknown as { activeElement?: HTMLElement | null };
  return doc.activeElement ?? null;
}

/**
 * Show the battle-result overlay over the active VN stage.
 * No-op when the VN renderer is not mounted.
 * @param summary - Terminal battle summary payload
 * @returns The mounted overlay element, or null when VN is inactive
 */
export function showBattleResultOverlay(summary: BattleSummaryView,): HTMLElement | null {
  const host = state.container;
  if (!host) { return null; }
  dismissBattleResultOverlay();

  const overlay = document.createElement("div",);
  overlay.className = "vn-battle-result-overlay";
  overlay.dataset.testid = "vn-battle-result-overlay";
  overlay.dataset.reducedMotion = String(prefersReducedMotion(),);
  overlay.setAttribute("role", "dialog",);
  // Non-modal: dismissing is optional and the rest of chat stays interactive.
  overlay.setAttribute("aria-modal", "false",);
  overlay.setAttribute("aria-label", "Battle result",);
  overlay.tabIndex = -1;

  const card = document.createElement("div",);
  card.className = "vn-battle-result-card";
  if (summary.winner) {
    card.classList.add(summary.winner === "player" ? "is-victory" : "is-defeat",);
  }

  const title = document.createElement("p",);
  title.className = "vn-battle-result-title";
  title.textContent = summary.winner === "player"
    ? "Victory"
    : summary.winner === "enemy"
    ? "Defeat"
    : "Battle over";

  card.append(title,);

  for (const line of summary.lines) {
    const row = document.createElement("p",);
    row.className = "vn-battle-result-line";
    row.textContent = line.replaceAll("**", "",);
    card.append(row,);
  }

  if (summary.prose) {
    const prose = document.createElement("p",);
    prose.className = "vn-battle-result-prose";
    prose.textContent = summary.prose;
    card.append(prose,);
  }

  const close = document.createElement("button",);
  close.type = "button";
  close.className = "vn-battle-result-close btn btn-ghost btn-sm";
  close.textContent = "Close";
  close.addEventListener("click", () => dismissBattleResultOverlay(),);
  card.append(close,);

  keyHandler = (e,) => {
    if (e.key !== "Escape") { return; }
    if (typeof e.preventDefault === "function") { e.preventDefault(); }
    dismissBattleResultOverlay();
  };

  overlay.addEventListener("keydown", keyHandler,);

  previouslyFocused = activeElement();
  overlay.append(card,);
  host.append(overlay,);
  overlayEl = overlay;
  close.focus?.();

  return overlay;
}

/**
 * Dismiss the mounted overlay (close control, Escape, or renderer teardown)
 * and restore focus to where it came from. Safe to call when none is open.
 * @returns {void}
 */
export function dismissBattleResultOverlay(): void {
  const overlay = overlayEl;
  if (!overlay) { return; }
  overlayEl = null;

  if (keyHandler) {
    overlay.removeEventListener("keydown", keyHandler,);
    keyHandler = null;
  }

  overlay.remove();
  const restore = previouslyFocused;
  previouslyFocused = null;
  restore?.focus?.();
}
