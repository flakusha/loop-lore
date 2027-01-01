// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// omni-search.ts uses the ambient apiFetch global (no htmx import), so the
// transport is stubbed by overwriting globalThis.apiFetch. This file OWNS the
// global for the duration of each test and restores it in afterEach — a
// leaked stub would hijack every other suite in this worker.
import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { DSL_FIELDS, } from "../../search/dsl";
import type { OmniNoticeGroup, OmniSearchNotice, OmniSearchResults, OmniSearchSurface, } from "./types";
import "./omni-search";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
type Listener = () => void;
const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  omniSearch?: () => Record<string, unknown>;
  location?: { assign: (url: string,) => void; search?: string; pathname?: string };
  history?: { replaceState?: (state: unknown, title: string, url?: string,) => void };
  addEventListener?: (type: string, fn: Listener,) => void;
  removeEventListener?: (type: string, fn: Listener,) => void;
  openAssetPreview?: (id: string,) => Promise<void>;
};

const originalApiFetch = g.apiFetch;
const originalLocation = g.location;
const originalHistory = g.history;
const originalAddEventListener = g.addEventListener;
const originalRemoveEventListener = g.removeEventListener;
const originalOpenAssetPreview = g.openAssetPreview;

interface SearchState {
  q: string;
  surface: OmniSearchSurface;
  chatId: string;
  loading: boolean;
  error: boolean;
  queried: string;
  results: OmniSearchResults;
  notices: OmniSearchNotice[];
  invalidIn: boolean;
  invalidChatId: boolean;
  suggestions: Array<{
    kind: "field" | "value";
    field: string;
    value?: string;
    label: string;
    insertText: string;
  }>;
  suggestOpen: boolean;
  suggestIndex: number;
  announcement: string;
  helpFields: Array<{ name: string; kind: string; detail: string }>;
  helpExamples: string[];
  announce(text: string,): void;
  updateSuggestions(event: Event,): void;
  acceptSuggestionAt(index: number,): boolean;
  suggestActiveId(): string | null;
  handleSuggestKeydown(event: KeyboardEvent,): void;
  readUrl(): void;
  writeUrl(): void;
  init(): Promise<void>;
  destroy(): void;
  noticesText(): string;
  localNoticesText(): string;
  malformedText(): string;
  noticeGroups(): OmniNoticeGroup[];
  selectSurface(surface: OmniSearchSurface,): Promise<void>;
  submit(): Promise<void>;
  total(): number;
  noResultsLabel(): string;
  surfaceLabel(): string;
  isActiveCategoryEmpty(): boolean;
  isDegradedEmpty(): boolean;
  showEmptyState(): boolean;
  activeEmptyLabel(): string;
  run(): Promise<void>;
  openChat(chatId: string,): void;
  openAsset(assetId: string,): void;
  openCharacter(characterId: string,): void;
}

function fresh(): SearchState {
  return g.omniSearch!() as unknown as SearchState;
}

const CHAT_ID = "123e4567-e89b-42d3-a456-426614174000";

let calls: string[] = [];
let navCalls: string[] = [];
let replaceCalls: Array<{ state: unknown; title: string; url?: string }> = [];
let popstateHandler: Listener | null = null;
let handler: ApiFetchMock = async () => Response.json({},);
const locationState: { assign: (url: string,) => void; search: string; pathname: string } = {
  assign: () => {},
  search: "",
  pathname: "/views/search",
};

beforeEach(() => {
  calls = [];
  navCalls = [];
  replaceCalls = [];
  popstateHandler = null;
  handler = async () => Response.json({},);
  g.apiFetch = async (url: string, opts?: RequestInit,) => {
    calls.push(url,);
    return handler(url, opts,);
  };

  locationState.assign = (url: string,) => {
    navCalls.push(url,);
  };

  locationState.search = "";
  locationState.pathname = "/views/search";
  g.location = locationState;
  g.history = {
    replaceState: (state: unknown, title: string, url?: string,) => {
      replaceCalls.push({ state, title, url, },);
    },
  };

  g.addEventListener = (type: string, fn: Listener,) => {
    if (type === "popstate") { popstateHandler = fn; }
  };

  g.removeEventListener = (type: string, fn: Listener,) => {
    if (type === "popstate" && popstateHandler === fn) { popstateHandler = null; }
  };

  g.openAssetPreview = async () => {};
},);

afterEach(() => {
  g.apiFetch = originalApiFetch;
  g.location = originalLocation;
  g.history = originalHistory;
  g.addEventListener = originalAddEventListener;
  g.removeEventListener = originalRemoveEventListener;
  g.openAssetPreview = originalOpenAssetPreview;
},);

const body = (): OmniSearchResults => ({
  chats: [{ chatId: "c1", chatName: "Tavern", },],
  messages: [{ messageId: "m1", chatId: "c1", snippet: "…the tavern…", },],
  assets: [{ assetId: "a1", filename: "map.png", matchScore: 0.9, },],
  characters: [{ characterId: "ch1", name: "Barkeep", avatarAssetId: null, },],
});

describe("omniSearch pure helpers", () => {
  test("total counts hits across the four surfaces", () => {
    const s = fresh();
    s.results = body();
    expect(s.total(),).toBe(4,);
  });

  test("openCharacter assigns the character edit link", () => {
    const s = fresh();
    s.openCharacter("ch 1",);
    expect(navCalls,).toEqual(["/character/ch%201/edit",],);
  });

  test("noResultsLabel interpolates the queried text", () => {
    const s = fresh();
    s.queried = "tavern";
    expect(s.noResultsLabel(),).toBe('No results for "tavern"',);
  });

  test("openChat assigns the chat deep link", () => {
    const s = fresh();
    s.openChat("c1",);
    expect(navCalls,).toEqual(["/chat/c1",],);
  });

  test("openAsset opens the asset preview", () => {
    const s = fresh();
    const seen: string[] = [];
    g.openAssetPreview = async (id: string,) => {
      seen.push(id,);
    };

    s.openAsset("a1",);
    expect(seen,).toEqual(["a1",],);
  });
});

describe("omniSearch run", () => {
  test("blank query resets state without fetching", async () => {
    const s = fresh();
    s.q = "   ";
    await s.run();
    expect(calls,).toEqual([],);
    expect(s.loading,).toBe(false,);
    expect(s.error,).toBe(false,);
    expect(s.queried,).toBe("",);
    expect(s.results,).toEqual({ chats: [], messages: [], assets: [], characters: [], },);
  });

  test("a query fans out to /api/search and stores grouped results", async () => {
    handler = async () => Response.json(body(),);
    const s = fresh();
    s.q = " tavern ";
    await s.run();
    expect(calls,).toEqual(["/api/v1/search?q=tavern",],);
    expect(s.error,).toBe(false,);
    expect(s.loading,).toBe(false,);
    expect(s.queried,).toBe("tavern",);
    expect(s.results.chats,).toHaveLength(1,);
    expect(s.results.messages[0]!.chatId,).toBe("c1",);
    expect(s.results.assets[0]!.filename,).toBe("map.png",);
  });

  test("a failed response flips the error state and clears results", async () => {
    handler = async () => Response.json({ error: "boom", }, { status: 500, },);
    const s = fresh();
    s.q = "tavern";
    await s.run();
    expect(s.error,).toBe(true,);
    expect(s.loading,).toBe(false,);
    expect(s.queried,).toBe("",);
    expect(s.results,).toEqual({ chats: [], messages: [], assets: [], characters: [], },);
  });

  test("a stale slow response never overwrites a newer one", async () => {
    let releaseFirst: (() => void) | null = null;
    const firstGate = new Promise<void>((resolve,) => {
      releaseFirst = resolve;
    },);

    handler = async (url: string,) => {
      if (url.includes("q=a%20b",)) { return Response.json({ chats: [], messages: [], assets: [], },); }
      await firstGate;
      return Response.json(body(),);
    };

    const s = fresh();
    s.q = "tavern";
    const first = s.run();
    s.q = "a b";
    await s.run();
    releaseFirst!();
    await first;
    expect(s.queried,).toBe("a b",);
    expect(s.results,).toEqual({ chats: [], messages: [], assets: [], characters: [], },);
    expect(s.loading,).toBe(false,);
  });
});

function firePopstate(): void {
  if (!popstateHandler) { throw new Error("popstate listener not registered",); }
  popstateHandler();
}

function tick(): Promise<void> {
  return new Promise((resolve,) => {
    setTimeout(resolve, 0,);
  },);
}

describe("omniSearch entry state (U4)", () => {
  test("deep-link prefills q/in/chatId, preserves scope, and auto-runs once", async () => {
    locationState.search = `?q=tavern&in=messages&chatId=${CHAT_ID}&scope=federation`;
    handler = async () => Response.json(body(),);
    const s = fresh();

    await s.init();

    expect(s.q,).toBe("tavern",);
    expect(s.surface,).toBe("messages",);
    expect(s.chatId,).toBe(CHAT_ID,);
    expect(calls,).toEqual([
      `/api/v1/search?q=${encodeURIComponent("in:messages tavern",)}&chatId=${CHAT_ID}`,
    ],);

    expect(s.queried,).toBe("tavern",);
    expect(replaceCalls,).toEqual([],);

    await s.selectSurface("assets",);
    expect(s.chatId,).toBe("",);
    expect(calls[1],).toBe(`/api/v1/search?q=${encodeURIComponent("in:assets tavern",)}`,);
    expect(replaceCalls,).toHaveLength(1,);
    expect(replaceCalls[0]!.url,).toBe(
      `/views/search?q=tavern&in=assets&scope=federation`,
    );

    s.destroy();
  });

  test("bare /views/search does not auto-run or rewrite the URL", async () => {
    const s = fresh();

    await s.init();

    expect(calls,).toEqual([],);
    expect(s.q,).toBe("",);
    expect(s.surface,).toBe("everywhere",);
    expect(s.results,).toEqual({ chats: [], messages: [], assets: [], characters: [], },);
    expect(replaceCalls,).toEqual([],);
    s.destroy();
  });

  test("everywhere sends no token; chip changes prepend a token and update the URL", async () => {
    handler = async () => Response.json(body(),);
    const s = fresh();
    await s.init();

    s.q = "tavern";
    await s.submit();
    expect(calls[0],).toBe("/api/v1/search?q=tavern",);
    expect(replaceCalls[0]!.url,).toBe("/views/search?q=tavern",);

    await s.selectSurface("messages",);
    expect(calls[1],).toBe(`/api/v1/search?q=${encodeURIComponent("in:messages tavern",)}`,);
    expect(replaceCalls[1]!.url,).toBe("/views/search?q=tavern&in=messages",);

    await s.selectSurface("everywhere",);
    expect(calls[2],).toBe("/api/v1/search?q=tavern",);
    expect(replaceCalls[2]!.url,).toBe("/views/search?q=tavern",);
    s.destroy();
  });

  test("does not double-prepend when the query already starts with an in: token", async () => {
    const s = fresh();
    s.surface = "messages";
    s.q = "in:assets castle";
    await s.run();
    expect(calls,).toEqual([`/api/v1/search?q=${encodeURIComponent("in:assets castle",)}`,],);
  });

  test("invalid in falls back to everywhere with a notice", async () => {
    locationState.search = "?q=tavern&in=bogus";
    handler = async () => Response.json(body(),);
    const s = fresh();

    await s.init();

    expect(s.surface,).toBe("everywhere",);
    expect(s.invalidIn,).toBe(true,);
    expect(calls,).toEqual(["/api/v1/search?q=tavern",],);
    expect(s.noticesText(),).toContain("Unknown search filter",);

    await s.selectSurface("chats",);
    expect(s.invalidIn,).toBe(false,);
    expect(replaceCalls[0]!.url,).toBe("/views/search?q=tavern&in=chats",);
    s.destroy();
  });

  test("malformed chatId is ignored with a notice and omitted from the API URL", async () => {
    locationState.search = "?q=tavern&chatId=not-a-uuid";
    handler = async () => Response.json(body(),);
    const s = fresh();

    await s.init();

    expect(s.chatId,).toBe("",);
    expect(s.invalidChatId,).toBe(true,);
    expect(calls,).toEqual(["/api/v1/search?q=tavern",],);
    expect(s.noticesText(),).toContain("invalid chat filter",);
    s.destroy();
  });

  test("deep link to a non-message surface ignores chatId", async () => {
    locationState.search = `?q=tavern&in=assets&chatId=${CHAT_ID}`;
    handler = async () => Response.json(body(),);
    const s = fresh();

    await s.init();

    expect(s.chatId,).toBe("",);
    expect(calls,).toEqual([`/api/v1/search?q=${encodeURIComponent("in:assets tavern",)}`,],);
    s.destroy();
  });

  test("switching to a non-message surface drops chatId from state, URL, and request", async () => {
    locationState.search = `?q=tavern&in=messages&chatId=${CHAT_ID}`;
    handler = async () => Response.json(body(),);
    const s = fresh();
    await s.init();
    expect(s.chatId,).toBe(CHAT_ID,);

    await s.selectSurface("chats",);

    expect(s.chatId,).toBe("",);
    expect(calls[1],).toBe(`/api/v1/search?q=${encodeURIComponent("in:chats tavern",)}`,);
    expect(replaceCalls[0]!.url,).toBe("/views/search?q=tavern&in=chats",);
    s.destroy();
  });

  test("local notices clear only when the surface actually changes", async () => {
    locationState.search = "?q=tavern&in=bogus";
    handler = async () => Response.json(body(),);
    const s = fresh();
    await s.init();
    expect(s.invalidIn,).toBe(true,);

    await s.submit();
    expect(s.invalidIn,).toBe(true,);

    await s.selectSurface("everywhere",);
    expect(s.invalidIn,).toBe(true,);

    await s.selectSurface("chats",);
    expect(s.invalidIn,).toBe(false,);
    s.destroy();
  });

  test("back/forward re-reads the URL and re-runs once under the sequence guard", async () => {
    let releaseFirst: (() => void) | null = null;
    const firstGate = new Promise<void>((resolve,) => {
      releaseFirst = resolve;
    },);

    locationState.search = "?q=first&in=messages";
    handler = async (url: string,) => {
      if (url.includes(encodeURIComponent("in:messages first",),)) {
        await firstGate;
        return Response.json({ chats: [], messages: [], assets: [], characters: [], },);
      }

      return Response.json(body(),);
    };

    const s = fresh();
    const initPromise = s.init();
    expect(calls,).toHaveLength(1,);

    locationState.search = "?q=second&in=assets";
    firePopstate();
    await tick();
    expect(calls,).toHaveLength(2,);
    expect(calls[1],).toBe(`/api/v1/search?q=${encodeURIComponent("in:assets second",)}`,);
    expect(s.queried,).toBe("second",);

    releaseFirst!();
    await initPromise;
    await tick();
    expect(s.queried,).toBe("second",);
    expect(s.results.chats,).toHaveLength(1,);
    expect(s.loading,).toBe(false,);
    s.destroy();
  });

  test("backend notices are additive; a response without notices renders none", async () => {
    handler = async () => Response.json({ ...body(), notices: [{ code: "unknown-field", field: "bogus", },], },);
    const s = fresh();
    s.q = "tavern";

    await s.run();
    expect(s.notices,).toEqual([{ code: "unknown-field", field: "bogus", },],);
    expect(s.noticesText(),).toBe("unknown-field: bogus",);

    handler = async () => Response.json(body(),);
    await s.run();
    expect(s.notices,).toEqual([],);
    expect(s.noticesText(),).toBe("",);
  });
});

interface KeyProbe {
  event: KeyboardEvent;
  prevented: boolean;
  stopped: boolean;
}

function keyProbe(key: string, composing = false,): KeyProbe {
  const probe: KeyProbe = {
    event: null as unknown as KeyboardEvent,
    prevented: false,
    stopped: false,
  };

  probe.event = {
    key,
    isComposing: composing,
    preventDefault() {
      probe.prevented = true;
    },
    stopPropagation() {
      probe.stopped = true;
    },
  } as unknown as KeyboardEvent;

  return probe;
}

function typeIn(s: SearchState, value: string, caret = value.length,): void {
  const target = { value, selectionStart: caret, selectionEnd: caret, };
  s.updateSuggestions({ target, } as unknown as Event,);
}

describe("omniSearch static-vocab suggestions (U7)", () => {
  test("field and enum completion make zero network requests", () => {
    const s = fresh();
    typeIn(s, "in",);
    expect(s.suggestOpen,).toBe(true,);
    expect(s.suggestions.map((item,) => item.insertText),).toEqual(["in:", "in-chat:",],);
    expect(calls,).toEqual([],);

    typeIn(s, "role:",);
    expect(s.suggestOpen,).toBe(true,);
    expect(s.suggestions.map((item,) => item.insertText),).toEqual([
      "role:user",
      "role:assistant",
      "role:character",
      "role:system",
    ],);

    expect(calls,).toEqual([],);
    expect(s.loading,).toBe(false,);
  });

  test("Tab accepts the highlighted enum and Enter accepts a field then reopens enums", () => {
    const s = fresh();
    typeIn(s, "role:as",);
    const tab = keyProbe("Tab",);
    s.handleSuggestKeydown(tab.event,);
    expect(tab.prevented,).toBe(true,);
    expect(s.q,).toBe("role:assistant",);
    expect(s.suggestOpen,).toBe(false,);

    typeIn(s, "ro",);
    expect(s.suggestions[0]!.insertText,).toBe("role:",);
    const enter = keyProbe("Enter",);
    s.handleSuggestKeydown(enter.event,);
    expect(enter.prevented,).toBe(true,);
    expect(s.q,).toBe("role:",);
    expect(s.suggestOpen,).toBe(true,);
    expect(s.suggestions[0]!.insertText,).toBe("role:user",);

    const enterValue = keyProbe("Enter",);
    s.handleSuggestKeydown(enterValue.event,);
    expect(s.q,).toBe("role:user",);
    expect(s.suggestOpen,).toBe(false,);
    expect(calls,).toEqual([],);
  });

  test("mouse click accepts the clicked suggestion", () => {
    const s = fresh();
    typeIn(s, "type:im",);
    expect(s.suggestions.map((item,) => item.insertText),).toEqual(["type:image",],);
    expect(s.acceptSuggestionAt(0,),).toBe(true,);
    expect(s.q,).toBe("type:image",);
    expect(s.suggestOpen,).toBe(false,);
    expect(s.acceptSuggestionAt(0,),).toBe(false,);
    expect(calls,).toEqual([],);
  });

  test("arrow keys move the highlight and wrap, driving aria-activedescendant", () => {
    const s = fresh();
    typeIn(s, "in:",);
    expect(s.suggestIndex,).toBe(0,);
    expect(s.suggestActiveId(),).toBe("omni-suggest-option-0",);

    const down = keyProbe("ArrowDown",);
    s.handleSuggestKeydown(down.event,);
    expect(down.prevented,).toBe(true,);
    expect(s.suggestIndex,).toBe(1,);

    s.handleSuggestKeydown(keyProbe("ArrowDown",).event,);
    expect(s.suggestIndex,).toBe(2,);

    const up = keyProbe("ArrowUp",);
    s.handleSuggestKeydown(up.event,);
    expect(up.prevented,).toBe(true,);
    expect(s.suggestIndex,).toBe(1,);

    s.handleSuggestKeydown(keyProbe("ArrowUp",).event,);
    s.handleSuggestKeydown(keyProbe("ArrowUp",).event,);
    expect(s.suggestIndex,).toBe(3,);
    expect(s.suggestActiveId(),).toBe("omni-suggest-option-3",);
  });

  test("Esc closes one layer and is not consumed when the popover is closed", () => {
    const s = fresh();
    typeIn(s, "ty",);
    expect(s.suggestOpen,).toBe(true,);

    const openEsc = keyProbe("Escape",);
    s.handleSuggestKeydown(openEsc.event,);
    expect(openEsc.prevented,).toBe(true,);
    expect(openEsc.stopped,).toBe(true,);
    expect(s.suggestOpen,).toBe(false,);
    expect(s.q,).toBe("ty",);
    expect(s.suggestActiveId(),).toBeNull();

    const closedEsc = keyProbe("Escape",);
    s.handleSuggestKeydown(closedEsc.event,);
    expect(closedEsc.prevented,).toBe(false,);
    expect(closedEsc.stopped,).toBe(false,);
    expect(s.q,).toBe("ty",);
  });

  test("popover stays hidden on empty query and on no matches", () => {
    const s = fresh();
    typeIn(s, "",);
    expect(s.suggestOpen,).toBe(false,);
    expect(s.suggestions,).toEqual([],);

    typeIn(s, "zzz",);
    expect(s.suggestOpen,).toBe(false,);
    expect(s.suggestions,).toEqual([],);

    typeIn(s, "bogus:",);
    expect(s.suggestOpen,).toBe(false,);
    expect(s.suggestions,).toEqual([],);

    typeIn(s, "in:as",);
    expect(s.suggestOpen,).toBe(true,);
    typeIn(s, "in:zz",);
    expect(s.suggestOpen,).toBe(false,);
    expect(s.suggestions,).toEqual([],);
  });

  test("closed popover leaves Enter submitting and Tab untouched", async () => {
    handler = async () => Response.json(body(),);
    const s = fresh();
    typeIn(s, "tavern",);
    expect(s.suggestOpen,).toBe(false,);

    const tab = keyProbe("Tab",);
    s.handleSuggestKeydown(tab.event,);
    expect(tab.prevented,).toBe(false,);
    expect(s.q,).toBe("tavern",);

    const enter = keyProbe("Enter",);
    s.handleSuggestKeydown(enter.event,);
    expect(enter.prevented,).toBe(true,);
    await tick();
    expect(calls,).toEqual(["/api/v1/search?q=tavern",],);
    expect(s.queried,).toBe("tavern",);
  });

  test("IME composition keys are ignored", () => {
    const s = fresh();
    typeIn(s, "in:",);
    const composing = keyProbe("Enter", true,);
    s.handleSuggestKeydown(composing.event,);
    expect(composing.prevented,).toBe(false,);
    expect(s.q,).toBe("in:",);
    expect(s.suggestOpen,).toBe(true,);
    expect(calls,).toEqual([],);
  });
});

describe("omniSearch chip+empty browse (X-3)", () => {
  test("assets and messages chips browse with an in:<surface> token when q is empty", async () => {
    const s = fresh();
    s.surface = "assets";
    await s.run();

    const m = fresh();
    m.surface = "messages";
    await m.run();

    expect(calls,).toEqual([
      "/api/v1/search?q=in%3Aassets",
      "/api/v1/search?q=in%3Amessages",
    ],);
  });

  test("everywhere with empty q keeps the empty state and sends nothing", async () => {
    const s = fresh();
    s.q = "   ";
    s.surface = "everywhere";
    await s.run();
    expect(calls,).toEqual([],);
    expect(s.queried,).toBe("",);
    expect(s.loading,).toBe(false,);
  });

  test("deep-linked chip with empty q browses on init and chip switch browses", async () => {
    locationState.search = "?in=assets&scope=federation";
    handler = async () => Response.json(body(),);
    const s = fresh();

    await s.init();
    expect(s.surface,).toBe("assets",);
    expect(calls,).toEqual(["/api/v1/search?q=in%3Aassets",],);
    expect(replaceCalls,).toEqual([],);

    await s.selectSurface("messages",);
    expect(calls[1],).toBe("/api/v1/search?q=in%3Amessages",);
    expect(replaceCalls[0]!.url,).toBe("/views/search?in=messages&scope=federation",);
    s.destroy();
  });
});

describe("omniSearch URL writer preservation (X-5)", () => {
  test("submit and chip switch preserve unknown params", async () => {
    locationState.search = `?scope=federation&origin=peer&utm=abc&q=old&in=messages&chatId=${CHAT_ID}`;
    handler = async () => Response.json(body(),);
    const s = fresh();
    s.readUrl();

    s.q = "tavern";
    await s.submit();
    expect(replaceCalls[0]!.url,).toBe(
      `/views/search?scope=federation&origin=peer&utm=abc&q=tavern&in=messages&chatId=${CHAT_ID}`,
    );

    await s.selectSurface("assets",);
    expect(replaceCalls[1]!.url,).toBe(
      `/views/search?scope=federation&origin=peer&utm=abc&q=tavern&in=assets`,
    );

    s.q = "";
    await s.submit();
    expect(replaceCalls[2]!.url,).toBe(
      `/views/search?scope=federation&origin=peer&utm=abc&in=assets`,
    );
  });
});

describe("omniSearch run-completion announcer (X-6)", () => {
  test("announces per-surface counts on hit completion and dedupes repeats", async () => {
    handler = async () => Response.json(body(),);
    const s = fresh();
    s.q = "tavern";
    await s.run();
    expect(s.announcement,).toBe("4 results: Chats 1, Messages 1, Assets 1, Characters 1",);

    s.announce("same",);
    s.announce("same",);
    expect(s.announcement,).toBe("same",);
  });

  test("announces zero hits and errors, and stays silent while typing", async () => {
    const s = fresh();
    typeIn(s, "nothing",);
    expect(s.announcement,).toBe("",);

    handler = async () => Response.json({ chats: [], messages: [], assets: [], characters: [], },);
    await s.run();
    expect(s.announcement,).toBe("No results.",);

    handler = async () => Response.json({ error: "boom", }, { status: 500, },);
    await s.run();
    expect(s.announcement,).toBe("Something went wrong while searching. Try again.",);
  });
});

describe("omniSearch registry-generated DSL help (X-7)", () => {
  test("help fields mirror DSL_FIELDS and exclude all-missing fields", () => {
    const s = fresh();
    const expected = Object.entries(DSL_FIELDS,)
      .filter(([, spec,],) =>
        Object.values(spec.surfaces,).some((support,) => {
          return support !== undefined && support.status !== "missing";
        },)
      )
      .map(([name,],) => name);

    expect(s.helpFields.map((field,) => field.name),).toEqual(expected,);
    expect(s.helpFields.length,).toBe(expected.length,);
    expect(expected,).toContain("co-linked",);
    expect(expected,).not.toContain("edited-by",);
    const size = s.helpFields.find((field,) => field.name === "size");
    expect(size?.detail,).toBe("number · assets",);
  });

  test("examples are 2-3 queries using only registry fields", () => {
    const s = fresh();
    expect(s.helpExamples.length,).toBeGreaterThanOrEqual(2,);
    expect(s.helpExamples.length,).toBeLessThanOrEqual(3,);
    for (const example of s.helpExamples) {
      for (const token of example.split(" ",)) {
        const field = token.split(":",)[0] ?? "";
        expect(Object.hasOwn(DSL_FIELDS, field,),).toBe(true,);
      }
    }
  });
});

describe("omniSearch notice strip (U4b)", () => {
  test("groups backend notices by surface with localized text and fields", () => {
    const s = fresh();
    s.notices = [
      { code: "unknown-field", field: "bogus", surface: "chats", },
      { code: "unsupported-field", field: "mime", surface: "assets", },
      { code: "conflicting-scope", surface: "chats", },
    ];

    const groups = s.noticeGroups();
    expect(groups.map((group,) => [group.surface, group.label,]),).toEqual([
      ["chats", "Chats",],
      ["assets", "Assets",],
    ],);

    expect(groups[0]!.notices,).toEqual([
      "Unknown field: bogus",
      "Conflicting scope — last surface filter wins",
    ],);

    expect(groups[1]!.notices,).toEqual(["Field not supported on this surface: mime",],);
  });

  test("a notice without surface lands in the general section", () => {
    const s = fresh();
    s.notices = [{ code: "clause-cap", },];
    expect(s.noticeGroups(),).toEqual([
      { surface: "", label: "General", notices: ["Too many clauses — extra clauses dropped",], },
    ],);
  });

  test("malformed notice renders near the input and also in the strip", async () => {
    handler = async () => Response.json({ ...body(), notices: [{ code: "malformed", },], },);
    const s = fresh();
    s.q = "role:";
    await s.run();
    expect(s.malformedText(),).toBe("Malformed query — searched as plain text",);
    expect(s.noticeGroups(),).toEqual([
      { surface: "", label: "General", notices: ["Malformed query — searched as plain text",], },
    ],);

    s.notices = [{ code: "unknown-field", field: "x", }, { code: "malformed", },];
    expect(s.malformedText(),).toBe("Malformed query — searched as plain text",);
  });

  test("unknown notice codes render raw without throwing", () => {
    const s = fresh();
    s.notices = [{ code: "brand-new-code", surface: "future-surface", },];
    expect(() => s.noticeGroups()).not.toThrow();
    expect(s.noticeGroups(),).toEqual([
      { surface: "future-surface", label: "future-surface", notices: ["brand-new-code",], },
    ],);

    expect(s.noticesText(),).toBe("brand-new-code",);
  });

  test("no notices key renders nothing; local invalid-param notices still work", async () => {
    handler = async () => Response.json(body(),);
    const s = fresh();
    s.q = "tavern";
    await s.run();
    expect(s.noticeGroups(),).toEqual([],);
    expect(s.malformedText(),).toBe("",);
    expect(s.localNoticesText(),).toBe("",);

    locationState.search = "?q=tavern&in=bogus&chatId=not-a-uuid";
    const t = fresh();
    await t.init();
    expect(t.localNoticesText(),).toBe(
      "Unknown search filter — searching everywhere instead. · Ignoring an invalid chat filter.",
    );

    expect(t.noticeGroups(),).toEqual([],);
    t.destroy();
  });
});

describe("omniSearch active-category empty / degraded-empty (M2/M12)", () => {
  test("active category empty shows category label and widen affordance state", async () => {
    handler = async () => Response.json({ chats: [], messages: [], assets: [], characters: [], },);
    const s = fresh();
    s.q = "tavern";
    s.surface = "messages";
    await s.run();

    expect(s.total(),).toBe(0,);
    expect(s.isActiveCategoryEmpty(),).toBe(true,);
    expect(s.showEmptyState(),).toBe(true,);
    expect(s.surfaceLabel(),).toBe("Messages",);
    expect(s.activeEmptyLabel(),).toBe('No Messages results for "tavern"',);
    expect(s.isDegradedEmpty(),).toBe(false,);

    await s.selectSurface("everywhere",);
    expect(s.surface,).toBe<OmniSearchSurface>("everywhere",);
    expect(s.isActiveCategoryEmpty(),).toBe(false,);
  });

  test("browse-empty on a non-everywhere chip is a visible active-category empty state", async () => {
    handler = async () => Response.json({ chats: [], messages: [], assets: [], characters: [], },);
    const s = fresh();
    s.surface = "assets";
    await s.run();

    expect(s.queried,).toBe("",);
    expect(s.total(),).toBe(0,);
    expect(s.showEmptyState(),).toBe(true,);
    expect(s.isActiveCategoryEmpty(),).toBe(true,);
    expect(s.activeEmptyLabel(),).toBe("No Assets results",);
  });

  test("degraded-empty is distinguished when notices accompany zero results", async () => {
    handler = async () =>
      Response.json({
        chats: [],
        messages: [],
        assets: [],
        characters: [],
        notices: [{ code: "unsupported-field", field: "mime", surface: "assets", },],
      },);

    const s = fresh();
    s.q = "mime:image/png";
    s.surface = "assets";
    await s.run();

    expect(s.total(),).toBe(0,);
    expect(s.isDegradedEmpty(),).toBe(true,);
    expect(s.isActiveCategoryEmpty(),).toBe(true,);
    expect(s.showEmptyState(),).toBe(true,);
    expect(s.noticeGroups()[0]!.label,).toBe("Assets",);
  });

  test("everywhere zero-results is not active-category empty", async () => {
    handler = async () => Response.json({ chats: [], messages: [], assets: [], characters: [], },);
    const s = fresh();
    s.q = "tavern";
    await s.run();

    expect(s.total(),).toBe(0,);
    expect(s.showEmptyState(),).toBe(true,);
    expect(s.isActiveCategoryEmpty(),).toBe(false,);
    expect(s.isDegradedEmpty(),).toBe(false,);
  });
});
