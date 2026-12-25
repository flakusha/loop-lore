// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { serveStaticPartial, } from "../../routes/views/static-partials";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { focusMessageById, messageSearch, SEARCH_NAV_MAX_OLDER_PAGES, } from "./message-search";
import type { ChatState, } from "./types";

// ── Mock apiFetch (message-search imports ./htmx) ──
// DOM-touching highlight/scroll helpers are stubbed per-context below, so no
// document stubbing is needed and CSS.escape is never reached.
let fetchCalls: { url: string; opts: RequestInit }[] = [];
let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts: opts ?? {}, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      return fetchHandler(url, opts ?? {},);
    },
  }),);
}

function mockFetch(status: number, body: unknown = {},): void {
  fetchHandler = () => Response.json(body, { status, },);
}

beforeEach(() => {
  fetchCalls = [];
  fetchHandler = null;
},);

afterEach(() => {
  fetchCalls = [];
  fetchHandler = null;
},);

function searchCtx(overrides: Record<string, unknown> = {},): Record<string, unknown> {
  return {
    activeChat: "chat-1",
    _msgSearchOpen: true,
    _msgSearchQuery: "",
    _msgSearchMatches: [],
    _msgSearchTotal: 0,
    _msgSearchIndex: 0,
    _msgSearchLoading: false,
    _msgSearchDebounce: null,
    _msgSearchToken: 0,
    $refs: {},
    applyMessageSearchHighlights: mock(() => {},),
    applySearchMatchActive: mock(() => {},),
    scrollToSearchMatch: mock(() => {},),
    ...overrides,
  };
}

describeOrSkip("messageSearch.runMessageSearch", () => {
  test("returns early without an active chat", async () => {
    const ctx = searchCtx({ activeChat: null, _msgSearchQuery: "hi", },);
    await messageSearch.runMessageSearch!.call(ctx,);
    expect(fetchCalls,).toHaveLength(0,);
  });

  test("clears matches on a blank query", async () => {
    const ctx = searchCtx({ _msgSearchQuery: "   ", _msgSearchMatches: ["m1",], _msgSearchTotal: 5, },);
    await messageSearch.runMessageSearch!.call(ctx,);
    expect(ctx._msgSearchMatches,).toEqual([],);
    expect(ctx._msgSearchTotal,).toBe(0,);
    expect(ctx._msgSearchIndex,).toBe(0,);
    expect(ctx.applyMessageSearchHighlights as ReturnType<typeof mock>,).toHaveBeenCalledTimes(1,);
    expect(fetchCalls,).toHaveLength(0,);
  });

  test("maps results and totals on success", async () => {
    mockFetch(200, { messages: [{ messageId: "m1", }, { messageId: "m2", },], },);
    const ctx = searchCtx({ _msgSearchQuery: "hello", },);
    await messageSearch.runMessageSearch!.call(ctx,);
    expect(fetchCalls[0]!.url,).toContain("/api/v1/search?chatId=chat-1&q=hello&limit=50",);
    expect(ctx._msgSearchMatches,).toEqual(["m1", "m2",],);
    expect(ctx._msgSearchTotal,).toBe(2,);
    expect(ctx._msgSearchIndex,).toBe(0,);
    expect(ctx._msgSearchLoading,).toBe(false,);
    expect(ctx.applyMessageSearchHighlights as ReturnType<typeof mock>,).toHaveBeenCalledTimes(1,);
    expect(ctx.scrollToSearchMatch as ReturnType<typeof mock>,).toHaveBeenCalledWith(0,);
  });

  test("defaults the total to the match count", async () => {
    mockFetch(200, { messages: [{ messageId: "m1", },], },);
    const ctx = searchCtx({ _msgSearchQuery: "x", },);
    await messageSearch.runMessageSearch!.call(ctx,);
    expect(ctx._msgSearchTotal,).toBe(1,);
  });

  test("clears matches on non-ok responses", async () => {
    mockFetch(500, {},);
    const ctx = searchCtx({ _msgSearchQuery: "x", _msgSearchMatches: ["old",], },);
    await messageSearch.runMessageSearch!.call(ctx,);
    expect(ctx._msgSearchMatches,).toEqual([],);
    expect(ctx._msgSearchTotal,).toBe(0,);
    expect(ctx._msgSearchLoading,).toBe(false,);
  });

  test("clears matches on network error", async () => {
    fetchHandler = () => {
      throw new Error("offline",);
    };

    const ctx = searchCtx({ _msgSearchQuery: "x", },);
    await messageSearch.runMessageSearch!.call(ctx,);
    expect(ctx._msgSearchMatches,).toEqual([],);
    expect(ctx._msgSearchLoading,).toBe(false,);
  });

  test("encodes chat ids and unicode queries", async () => {
    mockFetch(200, { messages: [], },);
    const ctx = searchCtx({ activeChat: "chat/1", _msgSearchQuery: "酒場", },);
    await messageSearch.runMessageSearch!.call(ctx,);
    expect(fetchCalls[0]!.url,).toContain(`chatId=${encodeURIComponent("chat/1",)}`,);
    expect(fetchCalls[0]!.url,).toContain(`q=${encodeURIComponent("酒場",)}`,);
  });

  // X-9: in-chat search sends plain terms only; DSL is not parsed client-side.
  test("passes DSL-shaped query through verbatim as q", async () => {
    mockFetch(200, { messages: [], },);
    const ctx = searchCtx({ _msgSearchQuery: "in:messages from:me hello", },);
    await messageSearch.runMessageSearch!.call(ctx,);
    const url = fetchCalls[0]!.url;
    expect(url,).toContain(`q=${encodeURIComponent("in:messages from:me hello",)}`,);
    expect(url,).not.toContain("from=me",);
  });

  // Regression: an older query's response landing after a newer one used to
  // overwrite the matches with its stale result set.
  test("drops a stale response when a newer query supersedes it", async () => {
    const { promise: gate, resolve: open, } = Promise.withResolvers<void>();
    fetchHandler = (url,) => {
      if (url.includes("q=old",)) {
        return gate.then(() => Response.json({ messages: [{ messageId: "stale", },], },));
      }

      return Promise.resolve(Response.json({ messages: [{ messageId: "fresh", },], },),);
    };

    const ctx = searchCtx({ _msgSearchQuery: "old", },);
    const stale = messageSearch.runMessageSearch!.call(ctx,);
    ctx._msgSearchQuery = "fresh";
    await messageSearch.runMessageSearch!.call(ctx,);
    open();
    await stale;

    expect(ctx._msgSearchMatches,).toEqual(["fresh",],);
    expect(ctx._msgSearchLoading,).toBe(false,);
  });

  // Regression: a response for the chat the user already left must not
  // highlight or scroll against the new chat's list.
  test("drops a response after the active chat changed", async () => {
    fetchHandler = () => Promise.resolve(Response.json({ messages: [{ messageId: "a", },], },),);
    const ctx = searchCtx({ _msgSearchQuery: "x", },);
    const pending = messageSearch.runMessageSearch!.call(ctx,);
    ctx.activeChat = "chat-2";
    await pending;
    expect(ctx._msgSearchMatches,).toEqual([],);
    expect(ctx._msgSearchLoading,).toBe(false,);
  });
},);

describeOrSkip("messageSearch navigation", () => {
  test("next wraps around the match list", () => {
    const ctx = searchCtx({ _msgSearchMatches: ["a", "b",], _msgSearchIndex: 1, },);
    messageSearch.nextMessageMatch!.call(ctx,);
    expect(ctx._msgSearchIndex,).toBe(0,);
    expect(ctx.scrollToSearchMatch as ReturnType<typeof mock>,).toHaveBeenCalledWith(0,);
  });

  test("prev wraps around the match list", () => {
    const ctx = searchCtx({ _msgSearchMatches: ["a", "b",], _msgSearchIndex: 0, },);
    messageSearch.prevMessageMatch!.call(ctx,);
    expect(ctx._msgSearchIndex,).toBe(1,);
  });

  test("next and prev ignore empty match lists", () => {
    const ctx = searchCtx({ _msgSearchMatches: [], _msgSearchIndex: 0, },);
    messageSearch.nextMessageMatch!.call(ctx,);
    messageSearch.prevMessageMatch!.call(ctx,);
    expect(ctx._msgSearchIndex,).toBe(0,);
    expect(ctx.scrollToSearchMatch as ReturnType<typeof mock>,).not.toHaveBeenCalled();
  });

  test("Enter advances, Shift+Enter goes back", () => {
    const next = mock(() => {},);
    const prev = mock(() => {},);
    const ctx = searchCtx({ nextMessageMatch: next, prevMessageMatch: prev, },);
    messageSearch.onMessageSearchEnter!.call(ctx, { shiftKey: false, } as KeyboardEvent,);
    expect(next,).toHaveBeenCalledTimes(1,);
    messageSearch.onMessageSearchEnter!.call(ctx, { shiftKey: true, } as KeyboardEvent,);
    expect(prev,).toHaveBeenCalledTimes(1,);
  });
},);

// The picker header link is static markup; assert it through the same partial
// server the app uses rather than reading the template file as text.
test("asset picker header links to the scoped search page", () => {
  const markup = serveStaticPartial("chat/message-list/_bubble-stats-debug-picker",);
  expect(markup,).not.toBeNull();
  expect(markup,).toContain('href="/views/search?in=assets"',);
});

describeOrSkip("messageSearch open/close", () => {
  test("closeMessageSearch resets every field", () => {
    const ctx = searchCtx({
      _msgSearchOpen: true,
      _msgSearchQuery: "hi",
      _msgSearchMatches: ["m1",],
      _msgSearchTotal: 3,
      _msgSearchIndex: 2,
    },);

    messageSearch.closeMessageSearch!.call(ctx,);
    expect(ctx._msgSearchOpen,).toBe(false,);
    expect(ctx._msgSearchQuery,).toBe("",);
    expect(ctx._msgSearchMatches,).toEqual([],);
    expect(ctx._msgSearchTotal,).toBe(0,);
    expect(ctx._msgSearchIndex,).toBe(0,);
    expect(ctx._msgSearchDebounce,).toBeNull();
  });

  test("toggle opens, resets, and focuses the input", () => {
    let focused = 0;
    const ctx = searchCtx({
      _msgSearchOpen: false,
      $nextTick: (fn: () => void,) => {
        fn();
      },
      $refs: {
        msgSearchInput: {
          focus: () => {
            focused++;
          },
        },
      },
    },);

    messageSearch.toggleMessageSearch!.call(ctx,);
    expect(ctx._msgSearchOpen,).toBe(true,);
    expect(focused,).toBe(1,);
  });

  test("toggle closes via closeMessageSearch", () => {
    const close = mock(() => {},);
    const ctx = searchCtx({ _msgSearchOpen: true, closeMessageSearch: close, },);
    messageSearch.toggleMessageSearch!.call(ctx,);
    expect(close,).toHaveBeenCalledTimes(1,);
  });

  test("onMessageSearchInput debounces the search", async () => {
    const ctx = searchCtx({ _msgSearchQuery: "x", },);
    let runs = 0;
    (ctx as Record<string, unknown>).runMessageSearch = () => {
      runs++;
    };

    messageSearch.onMessageSearchInput!.call(ctx,);
    expect(ctx._msgSearchDebounce,).not.toBeNull();
    // Poll for the debounced run instead of a fixed sleep: under full-suite
    // load a 300ms timer can fire well past a fixed 350ms wait (flake).
    const deadline = Date.now() + 10_000;
    while (runs === 0 && Date.now() < deadline) {
      await new Promise<void>((resolve,) => setTimeout(resolve, 25,));
    }

    expect(runs,).toBe(1,);
    messageSearch.closeMessageSearch!.call(ctx,);
    expect(ctx._msgSearchDebounce,).toBeNull();
  });

  test("rapid input coalesces into a single search", async () => {
    const ctx = searchCtx({ _msgSearchQuery: "x", },);
    let runs = 0;
    (ctx as Record<string, unknown>).runMessageSearch = () => {
      runs++;
    };

    messageSearch.onMessageSearchInput!.call(ctx,);
    messageSearch.onMessageSearchInput!.call(ctx,);
    messageSearch.onMessageSearchInput!.call(ctx,);
    const deadline = Date.now() + 10_000;
    while (runs === 0 && Date.now() < deadline) {
      await new Promise<void>((resolve,) => setTimeout(resolve, 25,));
    }

    expect(runs,).toBe(1,);
    messageSearch.closeMessageSearch!.call(ctx,);
  });
},);

// ── Fake DOM for the real highlight/scroll helpers ──
// bun test has no DOM and no CSS.escape; install identity stubs (same
// convention as chat-variants.test.ts / gallery-upload.test.ts).
const domHost = globalThis as unknown as {
  CSS?: unknown;
  document?: {
    querySelectorAll: (selector: string,) => unknown[];
    querySelector: (selector: string,) => unknown;
  };
};

const realCss = domHost.CSS;
const realDocument = domHost.document;

function fakeElement(initialClasses: string[] = [],): {
  classes: Set<string>;
  classList: { add: (c: string,) => void; remove: (c: string,) => void };
  scrollIntoView: ReturnType<typeof mock>;
} {
  const classes = new Set<string>(initialClasses,);
  return {
    classes,
    classList: {
      add: (c: string,) => {
        classes.add(c,);
      },
      remove: (c: string,) => {
        classes.delete(c,);
      },
    },
    scrollIntoView: mock(() => {},),
  };
}

/** Fake query scope: selector → elements map, like a DOM element. */
function fakeScope(elements: Record<string, unknown[]> = {},): {
  querySelectorAll: ReturnType<typeof mock>;
  querySelector: ReturnType<typeof mock>;
} {
  return {
    querySelectorAll: mock((sel: string,) => elements[sel] ?? []),
    querySelector: mock((sel: string,) => elements[sel]?.[0] ?? null),
  };
}

/** Context without the highlight helpers mocked, so the real impls run. */
function rawCtx(overrides: Record<string, unknown> = {},): Record<string, unknown> {
  return {
    activeChat: "chat-1",
    _msgSearchOpen: true,
    _msgSearchQuery: "",
    _msgSearchMatches: [],
    _msgSearchTotal: 0,
    _msgSearchIndex: 0,
    _msgSearchLoading: false,
    _msgSearchDebounce: null,
    _msgSearchToken: 0,
    $refs: {},
    applyMessageSearchHighlights: mock(() => {},),
    applySearchMatchActive: mock(() => {},),
    ...overrides,
  };
}

describeOrSkip("messageSearch highlight helpers (real implementations)", () => {
  beforeEach(() => {
    domHost.CSS = { escape: (value: string,) => value, };
  },);

  afterEach(() => {
    domHost.CSS = realCss;
    domHost.document = realDocument;
  },);

  test("applyMessageSearchHighlights marks matches and clears the active class", () => {
    const active = fakeElement(["search-match-active",],);
    const match = fakeElement();
    const scope = fakeScope({
      ".search-match-active": [active,],
      '[data-message-id="m1"]': [match,],
    },);

    const applyActive = mock(() => {},);
    const ctx = rawCtx({
      _msgSearchMatches: ["m1",],
      $refs: { messageList: scope, },
      applySearchMatchActive: applyActive,
    },);

    messageSearch.applyMessageSearchHighlights!.call(ctx,);
    expect(active.classes.has("search-match-active",),).toBe(false,);
    expect(match.classes.has("search-match",),).toBe(true,);
    expect(applyActive,).toHaveBeenCalledTimes(1,);
  });

  test("applyMessageSearchHighlights clears stale highlights when no matches", () => {
    const stale = fakeElement(["search-match",],);
    const scope = fakeScope({ ".search-match": [stale,], },);
    const ctx = rawCtx({ _msgSearchMatches: [], $refs: { messageList: scope, }, },);
    messageSearch.applyMessageSearchHighlights!.call(ctx,);
    expect(stale.classes.has("search-match",),).toBe(false,);
  });

  // Regression: a non-empty search used to leave the previous query's
  // .search-match classes on bubbles that no longer match.
  test("applyMessageSearchHighlights clears previous marks before re-marking", () => {
    const staleMark = fakeElement(["search-match",],);
    const fresh = fakeElement();
    const scope = fakeScope({
      ".search-match": [staleMark,],
      '[data-message-id="m2"]': [fresh,],
    },);

    const ctx = rawCtx({
      _msgSearchMatches: ["m2",],
      $refs: { messageList: scope, },
      applySearchMatchActive: mock(() => {},),
    },);

    messageSearch.applyMessageSearchHighlights!.call(ctx,);
    expect(staleMark.classes.has("search-match",),).toBe(false,);
    expect(fresh.classes.has("search-match",),).toBe(true,);
  });

  test("applyMessageSearchHighlights falls back to document without $refs.messageList", () => {
    const match = fakeElement();
    domHost.document = {
      querySelectorAll: (sel: string,) => (sel === '[data-message-id="m1"]' ? [match,] : []),
      querySelector: () => null,
    };

    const ctx = rawCtx({ _msgSearchMatches: ["m1",], $refs: {}, },);
    messageSearch.applyMessageSearchHighlights!.call(ctx,);
    expect(match.classes.has("search-match",),).toBe(true,);
  });

  test("applySearchMatchActive adds the active class to the current match", () => {
    const el = fakeElement();
    const scope = fakeScope({ '[data-message-id="m2"]': [el,], },);
    const ctx = rawCtx({ _msgSearchMatches: ["m1", "m2",], _msgSearchIndex: 1, $refs: { messageList: scope, }, },);
    messageSearch.applySearchMatchActive!.call(ctx,);
    expect(el.classes.has("search-match-active",),).toBe(true,);
  });

  test("applySearchMatchActive no-ops on an empty match list", () => {
    const scope = fakeScope();
    const ctx = rawCtx({ _msgSearchMatches: [], $refs: { messageList: scope, }, },);
    messageSearch.applySearchMatchActive!.call(ctx,);
    expect(scope.querySelector,).not.toHaveBeenCalled();
  });

  test("scrollToSearchMatch scrolls the matched bubble into view", () => {
    const el = fakeElement();
    const scope = fakeScope({ '[data-message-id="m1"]': [el,], },);
    const ctx = rawCtx({ _msgSearchMatches: ["m1",], $refs: { messageList: scope, }, },);
    messageSearch.scrollToSearchMatch!.call(ctx, 0,);
    expect(el.scrollIntoView,).toHaveBeenCalledWith({ behavior: "smooth", block: "center", },);
  });

  test("scrollToSearchMatch no-ops on an out-of-range index", () => {
    const scope = fakeScope();
    const ctx = rawCtx({ _msgSearchMatches: ["m1",], $refs: { messageList: scope, }, },);
    messageSearch.scrollToSearchMatch!.call(ctx, 5,);
    expect(scope.querySelector,).not.toHaveBeenCalled();
  });
},);

describeOrSkip("messageSearch older-hit navigation", () => {
  beforeEach(() => {
    domHost.CSS = { escape: (value: string,) => value, };
  },);

  afterEach(() => {
    domHost.CSS = realCss;
    domHost.document = realDocument;
  },);

  test("loads older pages with scroll suppression, then highlights and scrolls", async () => {
    const el = fakeElement();
    let present = false;
    const scope = {
      querySelector: mock(() => (present ? el : null)),
      querySelectorAll: mock(() => []),
    };

    const seenOpts: unknown[] = [];
    const loadOlderMessages = mock(async (opts: unknown,) => {
      seenOpts.push(opts,);
      if (seenOpts.length >= 2) { present = true; }
    },);

    const ctx = rawCtx({
      _msgSearchMatches: ["old-1",],
      hasMoreMessages: true,
      loadOlderMessages,
      $refs: { messageList: scope, },
      $nextTick: (fn: () => void,) => fn(),
    },);

    await messageSearch.scrollToSearchMatch!.call(ctx, 0,);
    expect(loadOlderMessages,).toHaveBeenCalledTimes(2,);
    expect(seenOpts[0],).toEqual({ preserveScroll: false, },);
    expect(ctx.applyMessageSearchHighlights as ReturnType<typeof mock>,).toHaveBeenCalledTimes(1,);
    expect(el.scrollIntoView,).toHaveBeenCalledWith({ behavior: "smooth", block: "center", },);
    expect(ctx._msgSearchNeedsOlder,).toBe(false,);
  });

  test("stops at the page bound and flags the explicit continue", async () => {
    const scope = {
      querySelector: mock(() => null),
      querySelectorAll: mock(() => []),
    };

    const loadOlderMessages = mock(async () => {},);
    const ctx = rawCtx({
      _msgSearchMatches: ["old-1",],
      hasMoreMessages: true,
      loadOlderMessages,
      $refs: { messageList: scope, },
      $nextTick: (fn: () => void,) => fn(),
    },);

    const outcome = await messageSearch.scrollToSearchMatch!.call(ctx, 0,);
    expect(loadOlderMessages,).toHaveBeenCalledTimes(SEARCH_NAV_MAX_OLDER_PAGES,);
    expect(ctx._msgSearchNeedsOlder,).toBe(true,);
    expect(outcome,).toBe("needs-older",);
  });

  test("stops when history is exhausted without flagging continue", async () => {
    const scope = {
      querySelector: mock(() => null),
      querySelectorAll: mock(() => []),
    };

    const ctx = rawCtx({
      _msgSearchMatches: ["old-1",],
      hasMoreMessages: true,
      $refs: { messageList: scope, },
      $nextTick: (fn: () => void,) => fn(),
    },);

    const loadOlderMessages = mock(async () => {
      ctx.hasMoreMessages = false;
    },);

    ctx.loadOlderMessages = loadOlderMessages;
    const outcome = await messageSearch.scrollToSearchMatch!.call(ctx, 0,);
    expect(loadOlderMessages,).toHaveBeenCalledTimes(1,);
    expect(ctx._msgSearchNeedsOlder,).toBe(false,);
    expect(outcome,).toBe("exhausted",);
  });

  test("continueSearchLoadOlder resumes navigation to the current match", async () => {
    const el = fakeElement();
    let present = false;
    const scope = {
      querySelector: mock(() => (present ? el : null)),
      querySelectorAll: mock(() => []),
    };

    const loadOlderMessages = mock(async () => {
      present = true;
    },);

    const ctx = rawCtx({
      _msgSearchMatches: ["old-1",],
      _msgSearchNeedsOlder: true,
      hasMoreMessages: true,
      loadOlderMessages,
      $refs: { messageList: scope, },
      $nextTick: (fn: () => void,) => fn(),
    },);

    ctx.scrollToSearchMatch = (idx: number,) => messageSearch.scrollToSearchMatch!.call(ctx, idx,);
    messageSearch.continueSearchLoadOlder!.call(ctx,);
    await new Promise((resolve,) => setTimeout(resolve, 0,));
    expect(ctx._msgSearchNeedsOlder,).toBe(false,);
    expect(el.scrollIntoView,).toHaveBeenCalled();
  });
},);

describeOrSkip("messageSearch toggle optional chains", () => {
  test("opens without $nextTick or a search input", () => {
    const ctx = rawCtx({ _msgSearchOpen: false, $refs: {}, },);
    messageSearch.toggleMessageSearch!.call(ctx,);
    expect(ctx._msgSearchOpen,).toBe(true,);
  });

  test("opens without a msgSearchInput ref", () => {
    let ticked = 0;
    const ctx = rawCtx({
      _msgSearchOpen: false,
      $refs: {},
      $nextTick: (fn: () => void,) => {
        ticked++;
        fn();
      },
    },);

    messageSearch.toggleMessageSearch!.call(ctx,);
    expect(ctx._msgSearchOpen,).toBe(true,);
    expect(ticked,).toBe(1,);
  });
},);

describeOrSkip("messageSearch global toggle", () => {
  const g = globalThis as Record<string, unknown>;
  let realAlpine: unknown;

  beforeEach(() => {
    domHost.CSS = { escape: (value: string,) => value, };
    realAlpine = g.Alpine;
    domHost.document = { querySelector: () => null, querySelectorAll: () => [], };
  },);

  afterEach(() => {
    domHost.CSS = realCss;
    domHost.document = realDocument;
    if (realAlpine === undefined) {
      delete g.Alpine;
    } else {
      g.Alpine = realAlpine;
    }
  },);

  test("no-ops when no chatState element exists", () => {
    const qs = mock((_sel: string,) => null);
    domHost.document = { querySelector: qs, querySelectorAll: () => [], };
    (g.toggleMessageSearch as () => void)();
    expect(qs,).toHaveBeenCalledWith("[x-data='chatState()']",);
  });

  test("no-ops when Alpine is undefined", () => {
    const qs = mock((_sel: string,) => ({}));
    domHost.document = { querySelector: qs, querySelectorAll: () => [], };
    delete g.Alpine;
    (g.toggleMessageSearch as () => void)();
    expect(qs,).toHaveBeenCalledWith("[x-data='chatState()']",);
  });

  test("dispatches through Alpine.$data", () => {
    const fn = mock(() => {},);
    const data = { toggleMessageSearch: fn, };
    const el = {};
    const qs = mock((_sel: string,) => el);
    domHost.document = { querySelector: qs, querySelectorAll: () => [], };
    g.Alpine = { $data: (e: unknown,) => (e === el ? data : {}), };
    (g.toggleMessageSearch as () => void)();
    expect(fn,).toHaveBeenCalledTimes(1,);
  });

  test("no-ops when the component toggle is not a function", () => {
    const el = {};
    const $data = mock(() => ({ toggleMessageSearch: "nope", }));
    domHost.document = { querySelector: () => el, querySelectorAll: () => [], };
    g.Alpine = { $data, };
    (g.toggleMessageSearch as () => void)();
    expect($data,).toHaveBeenCalledWith(el,);
  });
},);

describeOrSkip("focusMessageById", () => {
  test("seeds a single-match state and scrolls to the anchor", async () => {
    const scroll = mock(async () => "landed");
    const highlight = mock(() => {},);
    const ctx = rawCtx({
      activeChat: "c1",
      scrollToSearchMatch: scroll,
      applyMessageSearchHighlights: highlight,
    },);

    await focusMessageById(ctx as unknown as ChatState, "m-7",);
    expect(ctx._msgSearchMatches,).toEqual(["m-7",],);
    expect(ctx._msgSearchIndex,).toBe(0,);
    expect(highlight,).toHaveBeenCalledTimes(1,);
    expect(scroll,).toHaveBeenCalledWith(0,);
  });

  test("drops an unreachable id when the walk stops short", async () => {
    const ctx = rawCtx();
    ctx.scrollToSearchMatch = mock(async () => {
      ctx._msgSearchNeedsOlder = true;
      return "needs-older";
    },);

    await focusMessageById(ctx as unknown as ChatState, "gone",);
    expect(ctx._msgSearchMatches,).toEqual([],);
    expect(ctx._msgSearchTotal,).toBe(0,);
    expect(ctx._msgSearchNeedsOlder,).toBe(false,);
    expect(ctx.applyMessageSearchHighlights,).toHaveBeenCalledTimes(2,);
  });

  test("clears fake match state when the id is unreachable and history is exhausted", async () => {
    const ctx = rawCtx();
    ctx.scrollToSearchMatch = mock(async () => "exhausted");

    await focusMessageById(ctx as unknown as ChatState, "gone",);
    expect(ctx._msgSearchMatches,).toEqual([],);
    expect(ctx._msgSearchTotal,).toBe(0,);
    expect(ctx._msgSearchIndex,).toBe(0,);
    expect(ctx._msgSearchNeedsOlder,).toBe(false,);
    expect(ctx.applyMessageSearchHighlights,).toHaveBeenCalledTimes(2,);
  });
},);
