// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character Journey loader — detail modal (epic-character-growth).
 *
 * Fetches the arc stage + recent applied growth entries from the
 * character-growth API and renders them into `[data-field='journey']`.
 * Silently skips modals that predate the journey slot.
 */

import { safeResponseJson, } from "../../utils";
import type { feFetch, } from "../fe-fetch";
import { escapeHtml, } from "../html-escape";

// Shared feFetch — caller passes it in to avoid circular import
let _feFetch: typeof feFetch;

/** Per-container load sequence (same guard as the gallery tab): a slow
 * earlier journey must not paint over the character now in the modal. */
const journeySeqs = new WeakMap<HTMLElement, number>();

/**
 * @param fetchFn
 * @returns {void}
 */
export function initJourney(fetchFn: typeof feFetch,) {
  _feFetch = fetchFn;
}

/**
 * Load the character's journey into the modal.
 * @param modal
 * @param id
 */
export async function loadCharacterJourney(modal: HTMLElement, id: string,): Promise<void> {
  const container = modal.querySelector<HTMLElement>("[data-field='journey']",);
  if (!container) { return; }
  const seq = (journeySeqs.get(container,) ?? 0) + 1;
  journeySeqs.set(container, seq,);
  const current = () => journeySeqs.get(container,) === seq;
  try {
    const arcRes = await _feFetch(`/api/v1/character-growth/arc?actorId=${encodeURIComponent(id,)}`,);
    if (!arcRes.ok) { throw new Error(`arc request failed: ${arcRes.status}`,); }
    const arc = await safeResponseJson(arcRes,) as {
      arc: { currentStage: string; stageDescription: string | null } | null;
    };

    if (arc === null) { throw new Error("Malformed JSON response",); }

    if (!current()) { return; }
    if (!arc.arc) {
      // eslint-disable-next-line no-restricted-syntax -- static literal, no data interpolation
      container.innerHTML = "<div data-field='journey-empty'>No growth recorded yet.</div>";
      return;
    }

    const logRes = await _feFetch(
      `/api/v1/character-growth/growth-log?actorId=${encodeURIComponent(id,)}&limit=3`,
    );

    if (!logRes.ok) { throw new Error(`growth-log request failed: ${logRes.status}`,); }

    const log = await safeResponseJson(logRes,) as {
      entries?: Array<{ axis: string; eventType: string; reason: string | null; recordedAt: string }>;
    };

    if (log === null) { throw new Error("Malformed JSON response",); }

    const entries = Array.isArray(log.entries,) ? log.entries : [];
    const items = entries.map((e,) =>
      `<li class="character-journey-entry"><span class="entry-axis">${
        escapeHtml(e.axis,)
      }</span> <span class="entry-reason">${escapeHtml(e.reason ?? "",)}</span> <span class="entry-time">${
        escapeHtml(e.recordedAt,)
      }</span></li>`
    ).join("",);

    if (!current()) { return; }
    // eslint-disable-next-line no-restricted-syntax -- every interpolation is escapeHtml'd above
    container.innerHTML = `<div class="character-journey" data-testid="character-journey">` +
      `<h4 class="character-journey-title">Character Journey</h4>` +
      `<p class="character-journey-arc">Current arc: <strong>${escapeHtml(arc.arc.currentStage,)}</strong>` +
      (arc.arc.stageDescription ? ` — ${escapeHtml(arc.arc.stageDescription,)}` : "") +
      `</p>` +
      (items
        ? '<ul class="character-journey-entries">' + items + "</ul>"
        : '<p class="character-journey-empty">No growth recorded yet.</p>') +
      `</div>`;
  } catch {
    if (!current()) { return; }
    // eslint-disable-next-line no-restricted-syntax -- static literal, no data interpolation
    container.innerHTML = "<div data-field='journey-empty'>Journey unavailable.</div>";
  }
}
