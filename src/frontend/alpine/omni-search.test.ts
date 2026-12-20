// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// omni-search.ts uses the ambient apiFetch global (no htmx import), so the
// transport is stubbed by overwriting globalThis.apiFetch. This file OWNS the
// global for the duration of each test and restores it in afterEach — a
// leaked stub would hijack every other suite in this worker.
import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { OmniSearchNotice, OmniSearchResults, OmniSearchSurface, } from "./types";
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
  readUrl(): void;
  writeUrl(): void;
  init(): Promise<void>;
  destroy(): void;
  noticesText(): string;
  selectSurface(surface: OmniSearchSurface,): Promise<void>;
  submit(): Promise<void>;
  total(): number;
  noResultsLabel(): string;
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
    expect(replaceCalls,).toHaveLength(1,);
    expect(replaceCalls[0]!.url,).toBe(
      `/views/search?q=tavern&in=assets&chatId=${CHAT_ID}&scope=federation`,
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
