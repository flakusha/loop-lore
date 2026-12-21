// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 551
// Cohesive Alpine component: entry state, suggestions and result rendering for one page.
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

import { DSL_FIELDS, DSL_SURFACES, } from "../../search/dsl";
import type { DslFieldSpec, } from "../../search/dsl";
import { t, } from "./i18n";
import { jsonParseOr, } from "./json";
import { applySuggestion, computeSuggestions, type SuggestResult, } from "./omni-suggest";
import type {
  OmniHelpField,
  OmniNoticeGroup,
  OmniSearchNotice,
  OmniSearchResults,
  OmniSearchState,
  OmniSearchSurface,
} from "./types";

const EMPTY_RESULTS: OmniSearchResults = { chats: [], messages: [], assets: [], characters: [], };
const SURFACES: readonly OmniSearchSurface[] = ["chats", "messages", "assets", "characters",];
/** Surfaces that browse when a chip is selected with an empty query (X-3). */
const BROWSE_SURFACES: readonly OmniSearchSurface[] = ["assets", "messages",];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param value
 * @returns {boolean}
 */
function isSurface(value: string,): value is OmniSearchSurface {
  return value === "everywhere" || (SURFACES as readonly string[]).includes(value,);
}

/** Surfaces whose result set includes the messages group (chatId is meaningful). */
function includesMessages(surface: OmniSearchSurface,): boolean {
  return surface === "messages" || surface === "everywhere";
}
/**
 * @param spec - field registry entry
 * @returns Surfaces where this field is supported (not `missing`).
 */
function supportedSurfaces(spec: DslFieldSpec,): string[] {
  return DSL_SURFACES.filter((surface,) => {
    const support = spec.surfaces[surface];
    return support !== undefined && support.status !== "missing";
  },);
}

/** DSL help fields generated from the single-source registry (X-7). */
const HELP_FIELDS: readonly OmniHelpField[] = Object.entries(DSL_FIELDS,)
  .map(([name, spec,],): OmniHelpField | null => {
    const surfaces = supportedSurfaces(spec,);
    if (surfaces.length === 0) { return null; }
    return { name, kind: spec.kind, detail: `${spec.kind} · ${surfaces.join(", ",)}`, };
  },)
  .filter((field,): field is OmniHelpField => field !== null);

/** Example queries shown next to the generated field list (A3: hard-coded once). */
const HELP_EXAMPLES: readonly string[] = [
  "in:assets type:image width:>=1024",
  "in:messages role:assistant created:>=2026-01-01",
  "in:chats participant:alice",
];

/**
 * Run-completion announcement text for the polite live region (X-6).
 * @param results - grouped results from the last successful run
 * @returns Localized summary text
 */
function announcementFor(results: OmniSearchResults,): string {
  const total = results.chats.length + results.messages.length + results.assets.length +
    results.characters.length;

  if (total === 0) { return t("search.announce.noResults",); }

  const summary = [
    `${t("search.chats",)} ${results.chats.length}`,
    `${t("search.messages",)} ${results.messages.length}`,
    `${t("search.assets",)} ${results.assets.length}`,
    `${t("search.characters",)} ${results.characters.length}`,
  ].join(", ",);

  return t("search.announce.results", { count: total, summary, },);
}

/**
 * Localized label for a notice code; unknown codes render raw (U4b).
 * @param code - notice code from the backend
 * @returns localized label or the raw code
 */
function noticeLabel(code: string,): string {
  switch (code) {
    case "unknown-field":
      return t("search.notice.unknownField",);
    case "unsupported-field":
      return t("search.notice.unsupportedField",);
    case "bad-range":
      return t("search.notice.badRange",);
    case "malformed":
      return t("search.notice.malformed",);
    case "clause-cap":
      return t("search.notice.clauseCap",);
    case "unresolved-value":
      return t("search.notice.unresolvedValue",);
    case "conflicting-scope":
      return t("search.notice.conflictingScope",);
    default:
      return code;
  }
}

/**
 * Render one notice as a localized line with its field appended when present.
 * @param notice - backend DSL notice
 * @returns localized notice text
 */
function noticeText(notice: OmniSearchNotice,): string {
  const code = typeof notice.code === "string" ? notice.code : String(notice.code ?? "",);
  const base = noticeLabel(code,);
  const field = typeof notice.field === "string" && notice.field.length > 0 ? notice.field : "";
  return field ? `${base}: ${field}` : base;
}

/**
 * Localized group label for a notice surface; unknown surfaces render raw.
 * @param surface - notice surface ("" = general)
 * @returns localized label or raw surface string
 */
function noticeSurfaceLabel(surface: string,): string {
  switch (surface) {
    case "chats":
      return t("search.chats",);
    case "messages":
      return t("search.messages",);
    case "assets":
      return t("search.assets",);
    case "characters":
      return t("search.characters",);
    case "":
      return t("search.notices.general",);
    default:
      return surface;
  }
}

/**
 * Group backend notices by surface, preserving first-seen group order.
 * No-surface notices group under "" (general).
 * @param notices - backend DSL notices
 * @returns grouped notice sections
 */
function groupNotices(notices: readonly OmniSearchNotice[],): OmniNoticeGroup[] {
  const groups = new Map<string, OmniNoticeGroup>();
  for (const notice of notices) {
    if (typeof notice !== "object" || notice === null) { continue; }
    const surface = typeof notice.surface === "string" ? notice.surface : "";
    let group = groups.get(surface,);
    if (!group) {
      group = { surface, label: noticeSurfaceLabel(surface,), notices: [], };
      groups.set(surface, group,);
    }

    group.notices.push(noticeText(notice,),);
  }

  return [...groups.values(),];
}

globalThis.omniSearch = function(): OmniSearchState {
  // Monotonic request id: a slow earlier response must never overwrite a
  // newer one (typing fast past a long query).
  let requestSeq = 0;
  let initialized = false;
  let popHandler: (() => void) | null = null;
  let suggestResult: SuggestResult | null = null;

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
    suggestions: [],
    suggestOpen: false,
    suggestIndex: 0,
    announcement: "",
    helpFields: HELP_FIELDS.map((field,) => ({ ...field, })),
    helpExamples: [...HELP_EXAMPLES,],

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

      const rawChatId = includesMessages(this.surface,) ? params.get("chatId",) : null;
      if (rawChatId !== null && rawChatId !== "" && UUID_RE.test(rawChatId,)) {
        this.chatId = rawChatId;
        this.invalidChatId = false;
      } else {
        this.chatId = "";
        this.invalidChatId = rawChatId !== null && rawChatId !== "";
      }
    },

    /**
     * Update the polite live region only when the text changed (same
     * dedupe discipline as the battle panel announcer).
     * @param text - announcement text
     * @returns {void}
     */
    announce(text: string,) {
      if (this.announcement === text) { return; }
      this.announcement = text;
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

      const search = typeof globalThis.location?.search === "string" ? globalThis.location.search : "";
      const params = new URLSearchParams(search,);

      const q = this.q.trim();
      if (q !== "") { params.set("q", q,); }
      else { params.delete("q",); }

      if (this.surface !== "everywhere") { params.set("in", this.surface,); }
      else { params.delete("in",); }

// hint: Logic changed on both sides. Requires understanding intent of each change.
      if (this.chatId !== "" && this.surface === "messages") { params.set("chatId", this.chatId,); }
      else { params.delete("chatId",); }

      const queryString = params.toString();
      const url = queryString.length > 0 ? `${pathname}?${queryString}` : pathname;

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

      if (this.q.trim() !== "" || BROWSE_SURFACES.includes(this.surface,)) { await this.run(); }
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
     * Frontend-raised invalid-param notices only (not backend notices[]).
     * @returns {string}
     */
    localNoticesText() {
      const parts: string[] = [];
      if (this.invalidIn) { parts.push(t("search.invalidScope",),); }
      if (this.invalidChatId) { parts.push(t("search.invalidChat",),); }
      return parts.join(" · ",);
    },

    /**
     * Malformed-DSL notice text rendered next to the input (OD-8).
     * @returns {string}
     */
    malformedText() {
      return this.notices
        .filter((notice,) => notice?.code === "malformed")
        .map((notice,) => noticeText(notice,))
        .join(" · ",);
    },

    /**
     * Backend DSL notices grouped by surface; no-surface notices are general.
     * @returns {OmniNoticeGroup[]}
     */
    noticeGroups() {
      return groupNotices(this.notices,);
    },

    /**
     * Recompute static-vocabulary suggestions for the caret token. Synchronous
     * and network-free: never triggers or delays a search run.
     * @param event - input event whose target carries value + caret.
     * @returns {void}
     */
    updateSuggestions(event: Event,) {
      const target = event.target as HTMLInputElement | null;
      const value = target ? target.value : this.q;
      const caret = target && typeof target.selectionStart === "number"
        ? target.selectionStart
        : value.length;

      this.q = value;
      suggestResult = computeSuggestions(value, caret,);
      this.suggestions = suggestResult ? [...suggestResult.candidates,] : [];
      this.suggestIndex = 0;
      this.suggestOpen = this.suggestions.length > 0;
    },

    /**
     * Insert the suggestion at `index`, replacing the caret token range.
     * Value acceptance closes the popover; field acceptance re-opens it with
     * that field's enum values when any exist.
     * @param index - index into `suggestions`.
     * @returns true when a suggestion was inserted.
     */
    acceptSuggestionAt(index: number,) {
      const item = this.suggestions[index];
      if (!item || !suggestResult) { return false; }
      const applied = applySuggestion(this.q, suggestResult, item.insertText,);
      this.q = applied.value;
      const refs = (this as unknown as { $refs?: { input?: HTMLInputElement } }).$refs;
      const input = refs?.input;
      if (input) {
        input.value = applied.value;
        input.selectionStart = input.selectionEnd = applied.caret;
        input.focus();
      }

      if (item.kind === "value") {
        suggestResult = null;
        this.suggestions = [];
        this.suggestIndex = 0;
        this.suggestOpen = false;
      } else {
        suggestResult = computeSuggestions(applied.value, applied.caret,);
        this.suggestions = suggestResult ? [...suggestResult.candidates,] : [];
        this.suggestIndex = 0;
        this.suggestOpen = this.suggestions.length > 0;
      }

      return true;
    },

    /**
     * Active-descendant id for the highlighted option, or null when closed.
     * @returns {string | null}
     */
    suggestActiveId() {
      return this.suggestOpen && this.suggestions.length > 0
        ? `omni-suggest-option-${this.suggestIndex}`
        : null;
    },

    /**
     * Keyboard handling for the suggestion popover: Tab/Enter accept, arrows
     * move, Esc closes and consumes exactly this layer. When the popover is
     * closed Enter still submits and Esc is not consumed.
     * @param event - keydown event from the search input.
     * @returns {void}
     */
    handleSuggestKeydown(event: KeyboardEvent,) {
      if (event.isComposing) { return; }
      const open = this.suggestOpen && this.suggestions.length > 0;
      if (open) {
        if (event.key === "Tab" || event.key === "Enter") {
          event.preventDefault();
          this.acceptSuggestionAt(this.suggestIndex,);
          return;
        }

        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const count = this.suggestions.length;
          const delta = event.key === "ArrowDown" ? 1 : -1;
          this.suggestIndex = (this.suggestIndex + delta + count) % count;
          return;
        }

        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          suggestResult = null;
          this.suggestions = [];
          this.suggestIndex = 0;
          this.suggestOpen = false;
          return;
        }
      }

      if (event.key === "Enter") {
        event.preventDefault();
        void this.submit();
      }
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
      const changed = this.surface !== surface;
      this.surface = surface;
      if (changed) { this.invalidIn = false; }
      if (!includesMessages(surface,)) {
        this.chatId = "";
        this.invalidChatId = false;
      }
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
     * Localized label for the active surface filter.
     * @returns {string}
     */
    surfaceLabel() {
      switch (this.surface) {
        case "chats":
          return t("search.chats",);
        case "messages":
          return t("search.messages",);
        case "assets":
          return t("search.assets",);
        case "characters":
          return t("search.characters",);
        default:
          return t("search.scope.everywhere",);
      }
    },

    /**
     * True when a non-everywhere surface is selected and the run returned no hits.
     * @returns {boolean}
     */
    isActiveCategoryEmpty() {
      return this.surface !== "everywhere" && this.total() === 0;
    },

    /**
     * True when the run returned no hits but backend notices indicate
     * the query was partially degraded (parse/unsupported/conflict).
     * @returns {boolean}
     */
    isDegradedEmpty() {
      return this.total() === 0 && this.notices.length > 0;
    },

    /**
     * Empty-state visibility: a completed query/browse run with zero hits.
     * Includes browse mode (empty q + non-everywhere chip) which sets
     * queried to "" but still completes a run.
     * @returns {boolean}
     */
    showEmptyState() {
      const ran = this.queried !== "" || (this.announcement !== "" && this.surface !== "everywhere");
      return ran && !this.loading && !this.error && this.total() === 0;
    },

    /**
     * Empty-state heading for an active-category miss.
     * @returns {string}
     */
    activeEmptyLabel() {
      if (this.queried === "") {
        return t("search.noResultsInEmpty", { surface: this.surfaceLabel(), },);
      }

      return t("search.noResultsIn", { surface: this.surfaceLabel(), query: this.queried, },);
    },

    /**
     * Run the unified search for the current input (debounced by the view).
     * @returns {Promise<void>}
     */
    async run() {
      const q = this.q.trim();
      const seq = requestSeq + 1;
      requestSeq = seq;
      const browse = q === "" && BROWSE_SURFACES.includes(this.surface,);

      if (q === "" && !browse) {
        this.loading = false;
        this.error = false;
        this.queried = "";
        this.results = { ...EMPTY_RESULTS, };
        this.notices = [];
        this.announce("",);
        return;
      }

      // Surface axis → DSL token. The server owns DSL parsing; the frontend
      // only prepends the single `in:<surface>` token when not `everywhere`
      // and the query does not already carry one (no duplicate `in:`).
      // Chip + empty q is DSL-only browse (`in:assets` / `in:messages`, X-3).
      let sentQ = q;
      if (this.surface !== "everywhere" && !q.startsWith("in:",)) {
        sentQ = q === "" ? `in:${this.surface}` : `in:${this.surface} ${q}`;
      }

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
        this.announce(announcementFor(this.results,),);
      } catch {
        if (seq !== requestSeq) { return; }
        this.error = true;
        this.queried = "";
        this.results = { ...EMPTY_RESULTS, };
        this.notices = [];
        this.announce(t("search.error",),);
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
