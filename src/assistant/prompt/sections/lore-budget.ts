// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { PROMPT_DEFAULTS, } from "../../../config/sections/prompt";
import type { LoreScanReason, } from "../types";

/** Cap on pending steerings injected as foreshadowing per prompt. */
export const MAX_PROMPT_STEERINGS = PROMPT_DEFAULTS.loreMaxSteerings;

/** Cap on sibling-story convergent events injected per prompt. */
export const MAX_CONVERGENT_EVENTS = PROMPT_DEFAULTS.loreMaxConvergentEvents;

/**
 * Default token budget for the admitted lore section (TASK-ctx-lore-budget).
 * Constant entries are pinned inside the cap; everything else competes by
 * priority. The RUNTIME cap is `prompt.loreTokenBudget` (clamped into bounds
 * by `clampPromptBudget`); this constant is only the unconfigured default
 * and the pin the budget fixture relies on.
 */
export const MAX_LORE_TOKENS = 1024;

/**
 * Default token budget for the items section (item-mechanics wave, Lane A).
 * The runtime cap is `prompt.itemsTokenBudget` (clamped into bounds by
 * `clampPromptBudget`, resolved via `resolveSectionBudget`); this constant
 * is the unconfigured fallback. Lines beyond the cap are dropped in render
 * order (carried items first, then visible-here items).
 */
export const MAX_ITEM_TOKENS = PROMPT_DEFAULTS.itemsTokenBudget;

/** Per-entry gate outcome: admitted, how many keys matched, and why. */
export interface EntryAdmission {
  admitted: boolean;
  matched: number;
  reason: LoreScanReason;
}

export const reject = (reason: LoreScanReason,): EntryAdmission => ({ admitted: false, matched: 0, reason, });

// Lowercased word set from a scan window — shared by the selective
// activation matcher and reveal-condition keyword leaves.
export const windowWords = (window: string,): Set<string> => {
  const words = new Set<string>();
  for (const w of window.toLowerCase().split(/[^a-z0-9]+/i,)) {
    if (w) { words.add(w,); }
  }

  return words;
};
