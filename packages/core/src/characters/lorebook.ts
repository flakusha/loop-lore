// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character-attached lorebook shapes and share provenance, owned by core so
 * config schemas never import app source. The app's
 * `src/characters/spec/lorebook.ts` re-exports these for downstream callers.
 */

/** Self-reported origin of shareable content; never derived from ratings. */
export interface ContentProvenance {
  author: string;
  source: string;
  note?: string;
}

/** */
export interface LorebookData {
  name?: string;
  description?: string;
  scan_depth?: number;
  token_budget?: number;
  recursive_scanning?: boolean;
  entries: LorebookEntry[];
  /** Self-reported provenance when this lorebook is shared. */
  contentProvenance?: ContentProvenance;
}

/** */
export interface LorebookEntry {
  keys: string[];
  content: string;
  enabled: boolean;
  insertion_order: number;
  case_sensitive: boolean;
  name: string;
  priority: number;
  id: number;
  comment?: string;
  selective: boolean;
  constant: boolean;
  position: "before_char" | "after_char";
  use_regex?: boolean;
  /** Activation condition override (ticket FEAT-055). */
  key_type?: "keyword" | "regex";
  /** AND/OR activation groups: each inner array is AND, the outer array is OR. */
  key_groups?: string[][];
  /** How many recent user messages to scan for activation (default 1, max 10). */
  scan_depth?: number;
  /** Stochastic activation probability 0..1 for ambient lore. */
  activation_chance?: number;
  extensions?: Record<string, unknown>;
}
