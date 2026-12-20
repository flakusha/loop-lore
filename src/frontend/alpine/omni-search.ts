// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/frontend/alpine/omni-search.ts
//
// Omni-search page (`/views/search`): one debounced query fans out to the
// unified /api/search route and renders results grouped by surface
// (chats, messages, assets). Permission gating stays server-side — the
// route inherits each surface's visibility rules.
//
// Entry state (slice U4): reads `?q=&in=&chatId=&scope=` on init, translates
// the `in` surface axis into a prepended `in:<surface>` DSL token (the server
// owns parsing), forwards a validated `chatId`, and rewrites the URL on
// submit/chip clicks with `replaceState`. `in` (surface) is distinct from
// federation `scope` (instance) — they compose and are never merged.

import { t, } from "./i18n";
import { jsonParseOr, } from "./json";
import type {
  OmniSearchNotice,
  OmniSearchResults,
  OmniSearchState,
  OmniSearchSurface,
} from "./types";

const EMPTY_RESULTS: OmniSearchResults = { chats: [], messages: [], assets: [], characters: [], };
const SURFACES: readonly OmniSearchSurface[] = ["chats", "messages", "assets", "characters",];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param value
 * @returns {boolean}
 */
function isSurface(value: string,): value is OmniSearchSurface {
  return value === "everywhere" || (SURFACES as readonly string[]).includes(value,);
}

globalThis.omniSearch = function(): OmniSearchState {
  // Monotonic request id: a slow earlier response must never overwrite a
  // newer one (typing fast past a long query).
  let requestSeq = 0;
  let initialized = false;
  let scope = "";
  let popHandler: (() => void) | null = null;

  return {
    q: "",
    surface: "everywhere",
    chatId: "",
    loading: false,
    error: false,
    queried: "",
    results: { ...EMPTY_RESULTS, },
    notices: [],
    invalidIn: false,
    invalidChatId: false,

    /**
     * Read entry state from the current URL (`q`, `in`, `chatId`, `scope`).
     * Invalid `in`/`chatId` fall back with a local notice.
     * @returns {void}
     */
    readUrl() {
      const search = typeof globalThis.location?.search === "string" ? globalThis.location.search : "";
      const params = new URLSearchParams(search,);

      this.q = params.get("q",) ?? "";

      const rawSurface = params.get("in",);
      if (rawSurface === null || rawSurface === "" || rawSurface === "everywhere") {
        this.surface = "everywhere";
        this.invalidIn = false;
      } else if (isSurface(rawSurface,)) {
        this.surface = rawSurface;
        this.invalidIn = false;
      } else {
        this.surface = "everywhere";
        this.invalidIn = true;
      }

      const rawChatId = params.get("chatId",);
      if (rawChatId !== null && rawChatId !== "" && UUID_RE.test(rawChatId,)) {
        this.chatId = rawChatId;
        this.invalidChatId = false;
      } else {
        this.chatId = "";
        this.invalidChatId = rawChatId !== null && rawChatId !== "";
      }

      scope = params.get("scope",) ?? "";
    },

    /**
     * Rewrite the browser URL with the current params (`replaceState`, no
     * pushState history spam). `everywhere` and empty values are omitted.
     * @returns {void}
     */
    writeUrl() {
      const pathname = typeof globalThis.location?.pathname === "string"
        ? globalThis.location.pathname
        : "/views/search";

      const q = this.q.trim();
      const parts: string[] = [];
      if (q !== "") { parts.push(`q=${encodeURIComponent(q,)}`,); }
      if (this.surface !== "everywhere") { parts.push(`in=${this.surface}`,); }
      if (this.chatId !== "") { parts.push(`chatId=${encodeURIComponent(this.chatId,)}`,); }
      if (scope !== "") { parts.push(`scope=${encodeURIComponent(scope,)}`,); }
      const url = parts.length > 0 ? `${pathname}?${parts.join("&",)}` : pathname;

      this.invalidIn = false;
      this.invalidChatId = false;
      globalThis.history?.replaceState?.(null, "", url,);
    },

    /**
     * Alpine init: prefill from URL, wire popstate for back/forward, and run
     * once when the deep link carries a query. Bare `/views/search` stays idle.
     * @returns {Promise<void>}
     */
    async init() {
      if (initialized) { return; }
      initialized = true;

      this.readUrl();
      if (popHandler === null && typeof globalThis.addEventListener === "function") {
        popHandler = () => {
          this.readUrl();
          void this.run();
        };

        globalThis.addEventListener("popstate", popHandler,);
      }

      if (this.q.trim() !== "") { await this.run(); }
    },

    /**
     * Remove the popstate listener when the view unmounts.
     * @returns {void}
     */
    destroy() {
      if (popHandler !== null && typeof globalThis.removeEventListener === "function") {
        globalThis.removeEventListener("popstate", popHandler,);
        popHandler = null;
      }
    },

    /**
     * One-line summary of invalid-param fallbacks plus backend DSL notices.
     * @returns {string}
     */
    noticesText() {
      const parts: string[] = [];
      if (this.invalidIn) { parts.push(t("search.invalidScope",),); }
      if (this.invalidChatId) { parts.push(t("search.invalidChat",),); }
      for (const notice of this.notices) {
        parts.push(notice.field ? `${notice.code}: ${notice.field}` : notice.code,);
      }

      return parts.join(" · ",);
    },

    /**
     * Submit the current input: persist URL params, then run the search.
     * @returns {Promise<void>}
     */
    async submit() {
      this.writeUrl();
      await this.run();
    },

    /**
     * Switch the surface chip, update the URL, and re-run with the current query.
     * @param surface
     * @returns {Promise<void>}
     */
    async selectSurface(surface: OmniSearchSurface,) {
      this.surface = surface;
      this.writeUrl();
      await this.run();
    },

    /**
     * Total hit count across the four surfaces (drives the empty state).
     * @returns {number}
     */
    total() {
      return this.results.chats.length + this.results.messages.length + this.results.assets.length +
        this.results.characters.length;
    },

    /**
     * Empty-state heading with the failed query interpolated.
     * @returns {string}
     */
    noResultsLabel() {
      return t("search.noResults", { query: this.queried, },);
    },

    /**
     * Run the unified search for the current input (debounced by the view).
     * @returns {Promise<void>}
     */
    async run() {
      const q = this.q.trim();
      const seq = requestSeq + 1;
      requestSeq = seq;

      if (q === "") {
        this.loading = false;
        this.error = false;
        this.queried = "";
        this.results = { ...EMPTY_RESULTS, };
        this.notices = [];
        return;
      }

      // Surface axis → DSL token. The server owns DSL parsing; the frontend
      // only prepends the single `in:<surface>` token when not `everywhere`.
      const sentQ = this.surface !== "everywhere" ? `in:${this.surface} ${q}` : q;
      let url = `/api/v1/search?q=${encodeURIComponent(sentQ,)}`;
      if (this.chatId !== "") { url += `&chatId=${encodeURIComponent(this.chatId,)}`; }

      this.loading = true;
      this.error = false;
      try {
        const res = await apiFetch(url,);
        if (seq !== requestSeq) { return; }
        if (!res.ok) { throw new Error(`omni search failed: ${String(res.status,)}`,); }
        const data = jsonParseOr<Partial<OmniSearchResults> & { notices?: OmniSearchNotice[] }>(
          await res.text(),
          EMPTY_RESULTS,
        );

        this.queried = q;
        this.results = {
          chats: data.chats ?? [],
          messages: data.messages ?? [],
          assets: data.assets ?? [],
          characters: data.characters ?? [],
        };

        this.notices = Array.isArray(data.notices,) ? data.notices : [];
      } catch {
        if (seq !== requestSeq) { return; }
        this.error = true;
        this.queried = "";
        this.results = { ...EMPTY_RESULTS, };
        this.notices = [];
      } finally {
        if (seq === requestSeq) { this.loading = false; }
      }
    },

    /**
     * Open the chat a chat or message hit points at.
     * @param chatId
     */
    openChat(chatId: string,) {
      globalThis.location.assign(`/chat/${chatId}`,);
    },

    /**
     * Open the centered asset preview for an asset hit.
     * @param assetId
     */
    openAsset(assetId: string,) {
      void openAssetPreview(assetId,);
    },

    /**
     * Open the character edit page for a character hit.
     * @param characterId
     */
    openCharacter(characterId: string,) {
      globalThis.location.assign(`/character/${encodeURIComponent(characterId,)}/edit`,);
    },
  };
};
