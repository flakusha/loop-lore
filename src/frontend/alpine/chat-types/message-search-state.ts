// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Message search (message-search.ts) ──────────────────

/**
 * Outcome of one bounded navigation step: the match was reached, older
 * history remains to load (the bar offers an explicit continue), the walk
 * gave up because nothing older exists, or a newer action superseded it.
 */
export type SearchNavOutcome = "landed" | "needs-older" | "exhausted" | "superseded";
/** Alpine.js state for message search UI. */
export interface ChatMessageSearchState {
  _msgSearchOpen: boolean;
  _msgSearchQuery: string;
  _msgSearchMatches: string[];
  _msgSearchTotal: number;
  _msgSearchIndex: number;
  _msgSearchLoading: boolean;
  _msgSearchDebounce: ReturnType<typeof setTimeout> | null;
  /** Bumped per request; a stale response is dropped before it writes state. */
  _msgSearchToken: number;
  /** True when the bounded older-page loop stopped short of the match. */
  _msgSearchNeedsOlder: boolean;
  toggleMessageSearch(): void;
  onMessageSearchInput(): void;
  runMessageSearch(): Promise<void>;
  applyMessageSearchHighlights(): void;
  applySearchMatchActive(): void;
  scrollToSearchMatch(index: number,): Promise<SearchNavOutcome>;
  continueSearchLoadOlder(): void;
  nextMessageMatch(): void;
  prevMessageMatch(): void;
  onMessageSearchEnter(event: KeyboardEvent,): void;
  closeMessageSearch(): void;
}
