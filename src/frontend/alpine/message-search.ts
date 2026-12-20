// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── In-chat message search — highlight + keyboard navigation ──
//
// Adds a search toggle to the chat header (🔍). When opened, a search bar
// queries the FTS-backed GET /api/v1/search endpoint (scoped to the
// active chat), highlights matched message bubbles, shows an "N / M matches"
// counter, and supports Enter/Shift+Enter plus ↑/↓ navigation. Escape closes
// the bar and clears highlights.
//
// Message bubbles carry `data-message-id` (see components/chat/message-list.html);
// highlights are applied by toggling CSS classes on those elements.
import { safeResponseJson, } from "../../utils";
import { callChatStateAction, } from "./chat-state-global";
import { apiFetch, } from "./htmx";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "message-search", },);

const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_LIMIT = 50;
/**
 * Bound on older pages loaded while navigating to an absent hit: 10 pages x
 * 50 messages per explicit step. Past the bound the search bar offers
 * "Load older and continue" instead of fetching unboundedly.
 */
export const SEARCH_NAV_MAX_OLDER_PAGES = 10;

/**
 * Outcome of one bounded navigation step: the match was reached, older
 * history remains to load (the bar offers an explicit continue), the walk
 * gave up because nothing older exists, or a newer action superseded it.
 */
export type SearchNavOutcome = "landed" | "needs-older" | "exhausted" | "superseded";

/**
 * Message search state + methods, spread into the chat page component
 * (`chatState`) so it can read `this.activeChat`.
 */
export const messageSearch: Partial<ChatState> & ThisType<ChatState> = {
  _msgSearchOpen: false,
  _msgSearchQuery: "",
  _msgSearchMatches: [] as string[],
  _msgSearchTotal: 0,
  _msgSearchIndex: 0,
  _msgSearchLoading: false,
  _msgSearchDebounce: null as ReturnType<typeof setTimeout> | null,
  /** Bumped per request; a stale response is dropped before it writes state. */
  _msgSearchToken: 0,
  _msgSearchNeedsOlder: false,

  /**
   * @returns {void}
   */
  toggleMessageSearch() {
    this._msgSearchOpen = !this._msgSearchOpen;
    if (this._msgSearchOpen) {
      this._msgSearchMatches = [];
      this._msgSearchTotal = 0;
      this._msgSearchIndex = 0;
      this.applyMessageSearchHighlights();
      this.$nextTick?.(() => {
        const input = this.$refs?.msgSearchInput as HTMLInputElement | undefined;
        input?.focus();
      },);
    } else {
      this.closeMessageSearch();
    }
  },

  /**
   * @returns {void}
   */
  onMessageSearchInput() {
    if (this._msgSearchDebounce) { clearTimeout(this._msgSearchDebounce,); }
    this._msgSearchDebounce = setTimeout(() => {
      void this.runMessageSearch();
    }, SEARCH_DEBOUNCE_MS,);
  },

  /**
   * @returns {Promise<void>}
   */
  async runMessageSearch() {
    const chatId = this.activeChat;
    const q = this._msgSearchQuery.trim();
    if (!chatId) { return; }

    if (!q) {
      this._msgSearchMatches = [];
      this._msgSearchTotal = 0;
      this._msgSearchIndex = 0;
      this.applyMessageSearchHighlights();
      return;
    }

    this._msgSearchLoading = true;
    const token = ++this._msgSearchToken;
    try {
      const url = `/api/v1/search?chatId=${encodeURIComponent(chatId,)}&q=${
        encodeURIComponent(q,)
      }&limit=${SEARCH_LIMIT}`;

      const res = await apiFetch(url,);
      // A newer query (or a chat switch) supersedes this response.
      if (token !== this._msgSearchToken || this.activeChat !== chatId) { return; }
      if (!res.ok) {
        this._msgSearchMatches = [];
        this._msgSearchTotal = 0;
        return;
      }

      const body = (await safeResponseJson(res,)) as {
        messages?: { messageId: string }[];
      };

      if (token !== this._msgSearchToken || this.activeChat !== chatId) { return; }
      if (body === null) {
        throw new Error("Malformed JSON response",);
      }

      this._msgSearchMatches = Array.from(body.messages ?? [], (r,) => r.messageId,);
      this._msgSearchTotal = this._msgSearchMatches.length;
      this._msgSearchIndex = 0;
      this._msgSearchNeedsOlder = false;
      this.applyMessageSearchHighlights();
      this.scrollToSearchMatch(0,);
    } catch (error) {
      log.error("Message search failed", error instanceof Error ? error : new Error(String(error,),), { chatId, },);
      this._msgSearchMatches = [];
      this._msgSearchTotal = 0;
    } finally {
      this._msgSearchLoading = false;
    }
  },

  /** Add/remove highlight classes on message bubbles for the current match set. */
  /**
   * @returns {void}
   */
  applyMessageSearchHighlights() {
    const scope = this.$refs.messageList ?? document;
    scope.querySelectorAll<HTMLElement>(".search-match-active",).forEach((el,) =>
      el.classList.remove("search-match-active",)
    );

    // Clear the previous query's marks first, or bubbles that no longer match
    // keep their .search-match class and the counter undercounts highlights.
    scope.querySelectorAll<HTMLElement>(".search-match",).forEach((el,) => el.classList.remove("search-match",));

    const matches = this._msgSearchMatches;
    if (matches.length > 0) {
      const selector = Array.from(matches, (id,) => `[data-message-id="${CSS.escape(id,)}"]`,).join(",",);
      scope.querySelectorAll<HTMLElement>(selector,).forEach((el,) => el.classList.add("search-match",));
      this.applySearchMatchActive();
    } else {
      scope.querySelectorAll<HTMLElement>(".search-match",).forEach((el,) => el.classList.remove("search-match",));
    }
  },

  /** Highlight the current match as the active one. */
  /**
   * @returns {void}
   */
  applySearchMatchActive() {
    const current = this._msgSearchMatches[this._msgSearchIndex];
    if (!current) { return; }
    const el = this.$refs.messageList?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(current,)}"]`,) ??
      document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(current,)}"]`,);

    el?.classList.add("search-match-active",);
  },

  /**
   * Scroll to match `index`. When the hit is absent from the rendered list,
   * load older pages (bounded, scroll-restore suppressed) until it appears,
   * then highlight + scroll after Alpine settles. Past the bound, flag
   * `_msgSearchNeedsOlder` so the bar can offer an explicit continue.
   * @param {number} index
   * @returns {Promise<SearchNavOutcome>} how the bounded walk ended
   */
  async scrollToSearchMatch(index: number,): Promise<SearchNavOutcome> {
    const id = this._msgSearchMatches[index];
    if (!id) { return "exhausted"; }
    const findEl = () =>
      this.$refs.messageList?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id,)}"]`,) ??
        (typeof document !== "undefined"
          ? document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id,)}"]`,)
          : null);

    const el = findEl();
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center", },);
      return "landed";
    }

    const chatId = this.activeChat;
    const token = this._msgSearchToken;
    this._msgSearchNeedsOlder = false;
    for (let page = 0; page < SEARCH_NAV_MAX_OLDER_PAGES; page++) {
      if (token !== this._msgSearchToken || this.activeChat !== chatId) { return "superseded"; }
      if (this.hasMoreMessages === false || typeof this.loadOlderMessages !== "function") { return "exhausted"; }
      await this.loadOlderMessages({ preserveScroll: false, },);
      await new Promise<void>((resolve,) => {
        if (this.$nextTick) { this.$nextTick(() => resolve()); }
        else { resolve(); }
      },);

      if (token !== this._msgSearchToken || this.activeChat !== chatId) { return "superseded"; }
      const found = findEl();
      if (found) {
        this.applyMessageSearchHighlights();
        found.scrollIntoView({ behavior: "smooth", block: "center", },);
        return "landed";
      }

      if ((this.hasMoreMessages as boolean | undefined) === false) { return "exhausted"; }
    }

    if (token === this._msgSearchToken && this.activeChat === chatId) {
      this._msgSearchNeedsOlder = true;
      return "needs-older";
    }

    return "superseded";
  },

  /** Continue past the navigation bound toward the current match. */
  /**
   * @returns {void}
   */
  continueSearchLoadOlder() {
    this._msgSearchNeedsOlder = false;
    void this.scrollToSearchMatch(this._msgSearchIndex,);
  },

  /**
   * @returns {void}
   */
  nextMessageMatch() {
    if (this._msgSearchMatches.length === 0) { return; }
    this._msgSearchIndex = (this._msgSearchIndex + 1) % this._msgSearchMatches.length;
    this.applySearchMatchActive();
    this.scrollToSearchMatch(this._msgSearchIndex,);
  },

  /**
   * @returns {void}
   */
  prevMessageMatch() {
    if (this._msgSearchMatches.length === 0) { return; }
    this._msgSearchIndex = (this._msgSearchIndex - 1 + this._msgSearchMatches.length) % this._msgSearchMatches.length;
    this.applySearchMatchActive();
    this.scrollToSearchMatch(this._msgSearchIndex,);
  },

  /**
   * Enter → next match, Shift+Enter → previous.
   * @param event
   */
  onMessageSearchEnter(event: KeyboardEvent,) {
    if (event.shiftKey) { this.prevMessageMatch(); }
    else { this.nextMessageMatch(); }
  },

  /**
   * @returns {void}
   */
  closeMessageSearch() {
    if (this._msgSearchDebounce) { clearTimeout(this._msgSearchDebounce,); }
    this._msgSearchDebounce = null;
    this._msgSearchOpen = false;
    this._msgSearchQuery = "";
    this._msgSearchMatches = [];
    this._msgSearchTotal = 0;
    this._msgSearchIndex = 0;
    this._msgSearchNeedsOlder = false;
    this.applyMessageSearchHighlights();
  },
};

/**
 * One-shot deep-link focus (`?focusMessage=`): highlight and scroll to
 * `messageId` through the same bounded load-older path as in-chat search, so
 * an older hit is reached without duplicating the algorithm. No search bar is
 * open to offer "load older and continue", so an id the bound cannot reach is
 * dropped silently — the chat stays open, unhighlighted, with no error.
 * @param state - live chat state
 * @param messageId - message anchor from the URL
 * @returns {Promise<void>}
 */
export async function focusMessageById(state: ChatState, messageId: string,): Promise<void> {
  if (!messageId || !state.activeChat) { return; }
  state._msgSearchToken++;
  state._msgSearchMatches = [messageId,];
  state._msgSearchTotal = 1;
  state._msgSearchIndex = 0;
  state._msgSearchNeedsOlder = false;
  state.applyMessageSearchHighlights();
  // The state slice types this as Promise<void>; the implementation reports
  // the richer outcome, which tells a gave-up walk from a needs-older one.
  const outcome = await state.scrollToSearchMatch(0,) as void | SearchNavOutcome;
  // Stale/unknown anchor: nothing rendered and nothing older to load. Drop the
  // seeded match state so the chat opens plainly. A superseding action keeps
  // its own state.
  if (outcome === "needs-older" || outcome === "exhausted") {
    state._msgSearchMatches = [];
    state._msgSearchTotal = 0;
    state._msgSearchIndex = 0;
    state._msgSearchNeedsOlder = false;
    state.applyMessageSearchHighlights();
  }
}

// Expose a global toggle for the chat-header 🔍 button (header lives outside
// the chatState x-data scope). See chat-state-global.ts.
const g = globalThis as Record<string, unknown>;
g.toggleMessageSearch = function() {
  callChatStateAction("toggleMessageSearch",);
};
