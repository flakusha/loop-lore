// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors/** One chat hit from the unified `/api/search` route. */
export interface OmniChatHit {
  chatId: string;
  chatName: string;
}

/** One message hit from the unified `/api/search` route. */
export interface OmniMessageHit {
  messageId: string;
  chatId: string;
  snippet: string;
}

/** One asset hit from the unified `/api/search` route. */
export interface OmniAssetHit {
  assetId: string;
  filename: string;
  matchScore: number;
}

/** One character (actor) hit from the unified `/api/search` route. */
export interface OmniCharacterHit {
  characterId: string;
  name: string;
  avatarAssetId: string | null;
}

/** Grouped response payload of the unified `/api/search` route. */
export interface OmniSearchResults {
  chats: OmniChatHit[];
  messages: OmniMessageHit[];
  assets: OmniAssetHit[];
  characters: OmniCharacterHit[];
}

/** Search-page surface filter (`?in=`); distinct from federation `?scope=`. */
export type OmniSearchSurface = "everywhere" | "chats" | "messages" | "assets" | "characters";

/**
 * Additive DSL notice returned by the unified search route in DSL mode.
 * `code` and `surface` are widened to `string`: future backend codes/surfaces
 * must never break the frontend build or render (unknown codes render raw).
 */
export interface OmniSearchNotice {
  code: string;
  field?: string;
  surface?: string;
}

/** One surface-grouped section of the backend notices strip (U4b). */
export interface OmniNoticeGroup {
  /** Notified surface, or "" for the general (no-surface) section. */
  surface: string;
  /** Localized surface label (or raw surface / localized "General"). */
  label: string;
  /** Localized notice lines in arrival order. */
  notices: string[];
}

/** One static-vocabulary item in the omni-search suggestion popover. */
export interface OmniSuggestItem {
  kind: "field" | "value";
  field: string;
  value?: string;
  label: string;
  insertText: string;
}

/** One registry-generated field row in the omni-search DSL help block. */
export interface OmniHelpField {
  name: string;
  kind: string;
  detail: string;
}

/** Omni-search page component (`/views/search`, unified cross-surface search). */
export interface OmniSearchState {
  q: string;
  /** Active `?in=` surface filter (default `everywhere`). */
  surface: OmniSearchSurface;
  /** Validated `?chatId=` forwarded to the search route ("" when absent/invalid). */
  chatId: string;
  loading: boolean;
  error: boolean;
  /** Query the current `results` belong to ("" until a search succeeded). */
  queried: string;
  results: OmniSearchResults;
  notices: OmniSearchNotice[];
  /** Invalid `?in=` fell back to `everywhere`. */
  invalidIn: boolean;
  /** Invalid `?chatId=` was ignored. */
  invalidChatId: boolean;
  /** Static-vocabulary suggestions for the caret token. */
  suggestions: OmniSuggestItem[];
  /** Popover visibility (hidden on empty query / no matches). */
  suggestOpen: boolean;
  /** Highlighted suggestion index. */
  suggestIndex: number;
  /** Polite live-region text for the last completed run ("" before first run). */
  announcement: string;
  /** Registry-derived DSL help fields (generated from DSL_FIELDS). */
  helpFields: OmniHelpField[];
  /** Example DSL queries shown in the help block. */
  helpExamples: string[];
  updateSuggestions: (event: Event,) => void;
  announce: (text: string,) => void;
  acceptSuggestionAt: (index: number,) => boolean;
  suggestActiveId: () => string | null;
  handleSuggestKeydown: (event: KeyboardEvent,) => void;
  readUrl: () => void;
  writeUrl: () => void;
  init: () => Promise<void>;
  destroy: () => void;
  noticesText: () => string;
  localNoticesText: () => string;
  malformedText: () => string;
  noticeGroups: () => OmniNoticeGroup[];
  selectSurface: (surface: OmniSearchSurface,) => Promise<void>;
  submit: () => Promise<void>;
  total: () => number;
  noResultsLabel: () => string;
  surfaceLabel: () => string;
  isActiveCategoryEmpty: () => boolean;
  isDegradedEmpty: () => boolean;
  showEmptyState: () => boolean;
  activeEmptyLabel: () => string;
  run: () => Promise<void>;
  openChat: (chatId: string,) => void;
  openAsset: (assetId: string,) => void;
  openCharacter: (characterId: string,) => void;
}
