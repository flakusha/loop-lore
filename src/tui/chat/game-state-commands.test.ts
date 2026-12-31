// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for `/game-state` and `/location-state` text commands. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  dispatchGameStateCommand,
  GAME_STATE_COMMANDS,
  setFetch,
} from "./game-state-commands";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Per-URL payload map; unlisted URLs resolve to the shared fallback. */
let payloads: Record<string, unknown> = {};
let failUrls: Record<string, string> = {};
let failStatus: Record<string, number> = {};
let throwUrls: Record<string, Error> = {};

const stubFetch = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
  calls.push({ url, options: options ?? {}, },);
  const path = url.replace(/^https?:\/\/[^/]+/, "",);
  if (path in throwUrls) { return Promise.reject(throwUrls[path]!,); }
  if (path in failStatus) {
    return Promise.resolve({
      ok: false,
      status: failStatus[path]!,
      error: new Error("denied",),
      headers: new Headers(),
    },);
  }

  if (path in failUrls) {
    return Promise.resolve({ ok: false, error: new Error(failUrls[path]!,), headers: new Headers(), },);
  }

  return Promise.resolve({ ok: true, data: payloads[path] as T, status: 200, headers: new Headers(), },);
};

/** Minimal host capturing transcript lines and errors. */
function makeHost(chatId: string | null = "chat-1",): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  const host: ChatHost & { shown: string[]; errors: string[] } = {
    requestRender: noop,
    chatId,
    messages: [] as ChatMessage[],
    isSending: false,
    sessionToken: "tok-1",
    sendTimeoutMs: 300_000,
    addMessage: (message: ChatMessage,) => shown.push(message.content,),
    setMessages: noop,
    scrollToBottom: noop,
    showTyping: noop,
    hideTyping: noop,
    showError: (message: string,) => errors.push(message,),
    shown,
    errors,
  };

  return host;
}

const LATEST = {
  data: {
    messageId: "m-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    state: {
      grid: { width: 10, height: 8, },
      entities: [
        { id: "e-1", name: "Hero", kind: "pc", x: 1, y: 1, },
        { id: "e-2", name: "Goblin", kind: "enemy", x: 5, y: 5, },
      ],
      items: [{ id: "i-1", name: "Sword", x: 2, y: 2, },],
      caption: "Tavern brawl",
    },
    analysis: {
      movements: [{ entityId: "e-1", from: { x: 1, y: 1, }, to: { x: 2, y: 1, }, },],
      added: ["e-2",],
      removed: ["e-9",],
    },
  },
  binding: { mapId: "map-1", originX: 0, originY: 0, cellSize: 1, },
};

const HISTORY = {
  data: [
    { id: "g-2", messageId: "m-1", createdAt: "2026-01-01T00:01:00.000Z", },
    { id: "g-1", messageId: null, createdAt: "2026-01-01T00:00:00.000Z", },
  ],
};

const LOCATION_ROW = {
  id: "ls-1",
  location_id: "loc-1",
  world_id: "world-1",
  weather: "rainy",
  time_of_day: null,
  atmosphere: "cozy",
  description_override: "A quiet tavern",
  npcs_present: "[]",
  items_available: '["mug"]',
  hazards: "[]",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const LOC_PATH = "/api/v1/locations/loc-1/state";

afterEach(() => {
  calls.length = 0;
  payloads = {};
  failUrls = {};
  failStatus = {};
  throwUrls = {};
  setFetch(safeFetch,);
},);

describe("game-state command registry", () => {
  it("registers /game-state and /location-state", () => {
    expect(GAME_STATE_COMMANDS,).toEqual([
      { name: "game-state", descriptionKey: "commands.gameState", },
      { name: "location-state", descriptionKey: "commands.locationState", },
    ],);
  });
});

describe("dispatchGameStateCommand ownership", () => {
  it("ignores commands it does not own", async () => {
    setFetch(stubFetch,);
    const host = makeHost();
    await expect(dispatchGameStateCommand(host, "/inspect",),).resolves.toBe(false,);
    expect(calls,).toEqual([],);
    expect(host.shown,).toEqual([],);
  });

  it("rejects malformed owned command text with usage and never falls through", async () => {
    setFetch(stubFetch,);
    const host = makeHost();
    await expect(dispatchGameStateCommand(host, "/game-statex",),).resolves.toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors[0],).toContain("Usage: /game-state",);
  });
});

describe("/game-state", () => {
  it("requires an active chat", async () => {
    setFetch(stubFetch,);
    const host = makeHost(null,);
    await expect(dispatchGameStateCommand(host, "/game-state",),).resolves.toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors,).toEqual(["No active chat. Create or select a chat first.",],);
  });

  it("rejects extra arguments without fetching", async () => {
    setFetch(stubFetch,);
    const host = makeHost();
    await expect(dispatchGameStateCommand(host, "/game-state bogus",),).resolves.toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors[0],).toContain("Usage: /game-state",);
  });

  it("fetches latest state and history and renders the digest", async () => {
    setFetch(stubFetch,);
    payloads = {
      "/api/v1/chats/chat-1/game-state": LATEST,
      "/api/v1/chats/chat-1/game-states?limit=5": HISTORY,
    };

    const host = makeHost();
    await expect(dispatchGameStateCommand(host, "/game-state",),).resolves.toBe(true,);

    expect(calls.map((c,) => `${c.options.method ?? "GET"} ${c.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/chats/chat-1/game-state",
      "GET http://localhost:3000/api/v1/chats/chat-1/game-states?limit=5",
    ],);

    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok-1", },);
    expect(calls[1]!.options.auth,).toEqual({ sessionToken: "tok-1", },);
    expect(host.errors,).toEqual([],);

    const block = host.shown[0]!;
    expect(block,).toContain("Game state — chat-1",);
    expect(block,).toContain("grid: 10x8 | entities: 2 | items: 1 | caption: Tavern brawl",);
    expect(block,).toContain("captured: 2026-01-01T00:00:00.000Z (message m-1)",);
    expect(block,).toContain("movement: 1 | added: 1 | removed: 1",);
    expect(block,).toContain("- e-1: (1,1) -> (2,1)",);
    expect(block,).toContain("added: e-2",);
    expect(block,).toContain("removed: e-9",);
    expect(block,).toContain("binding: map map-1 origin (0,0) cell 1",);
    expect(block,).toContain("history (2):",);
    expect(block,).toContain("- 2026-01-01T00:01:00.000Z (message m-1) g-2",);
    expect(block,).toContain("- 2026-01-01T00:00:00.000Z (message (none)) g-1",);
  });

  it("renders the first state without analysis and empty history", async () => {
    setFetch(stubFetch,);
    payloads = {
      "/api/v1/chats/chat-1/game-state": {
        data: {
          messageId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          state: { grid: { width: 4, height: 3, }, entities: [], },
          analysis: null,
        },
        binding: null,
      },
      "/api/v1/chats/chat-1/game-states?limit=5": { data: [], },
    };

    const host = makeHost();
    await dispatchGameStateCommand(host, "/game-state",);
    const block = host.shown[0]!;
    expect(block,).toContain("grid: 4x3 | entities: 0",);
    expect(block,).not.toContain("items:",);
    expect(block,).not.toContain("caption:",);
    expect(block,).toContain("captured: 2026-01-01T00:00:00.000Z (message (none))",);
    expect(block,).toContain("movement: (no previous state)",);
    expect(block,).not.toContain("binding:",);
    expect(block,).toContain("history: (none)",);
  });

  it("reports 404 as no game state without fetching history", async () => {
    setFetch(stubFetch,);
    failStatus = { "/api/v1/chats/chat-1/game-state": 404, };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/game-state",);
    expect(calls.length,).toBe(1,);
    expect(host.errors,).toEqual([],);
    expect(host.shown,).toEqual(["No game state for this chat.",],);
  });

  it("reports permission errors via showError", async () => {
    setFetch(stubFetch,);
    failStatus = { "/api/v1/chats/chat-1/game-state": 403, };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/game-state",);
    expect(host.errors,).toEqual(["Game state failed: HTTP 403",],);
    expect(host.shown,).toEqual([],);
  });

  it("reports network failures via showError", async () => {
    setFetch(stubFetch,);
    failUrls = { "/api/v1/chats/chat-1/game-state": "socket down", };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/game-state",);
    expect(host.errors,).toEqual(["Game state failed: socket down",],);
    expect(host.shown,).toEqual([],);
  });

  it("reports thrown transport errors via showError", async () => {
    setFetch(stubFetch,);
    throwUrls = { "/api/v1/chats/chat-1/game-state": new Error("boom",), };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/game-state",);
    expect(host.errors,).toEqual(["Game state failed: boom",],);
  });

  it("reports history failures via showError", async () => {
    setFetch(stubFetch,);
    payloads = { "/api/v1/chats/chat-1/game-state": LATEST, };
    failStatus = { "/api/v1/chats/chat-1/game-states?limit=5": 401, };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/game-state",);
    expect(host.errors,).toEqual(["Game-state history failed: HTTP 401",],);
    expect(host.shown,).toEqual([],);
  });
});

describe("/location-state", () => {
  it("rejects a missing location id with usage", async () => {
    setFetch(stubFetch,);
    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state",);
    expect(calls,).toEqual([],);
    expect(host.errors[0],).toContain("Usage: /location-state <locationId>",);
  });

  it("reads the current location state", async () => {
    setFetch(stubFetch,);
    payloads = { [LOC_PATH]: LOCATION_ROW, };
    const host = makeHost(null,);
    await dispatchGameStateCommand(host, "/location-state loc-1",);
    expect(calls.map((c,) => `${c.options.method ?? "GET"} ${c.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/locations/loc-1/state",
    ],);

    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok-1", },);
    const block = host.shown[0]!;
    expect(block,).toContain("Location state — loc-1",);
    expect(block,).toContain("location: loc-1",);
    expect(block,).toContain("weather: rainy",);
    expect(block,).toContain("time_of_day: (unset)",);
    expect(block,).toContain("atmosphere: cozy",);
    expect(block,).toContain("description_override: A quiet tavern",);
    expect(block,).toContain('items_available: ["mug"]',);
    expect(block,).toContain("updated: 2026-01-01T00:00:00.000Z",);
  });

  it("PUTs selected string fields with merge payload shape", async () => {
    setFetch(stubFetch,);
    payloads = {
      [LOC_PATH]: { ...LOCATION_ROW, weather: "sunny", time_of_day: "dusk", },
    };

    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state loc-1 set weather=sunny time_of_day=dusk",);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe("http://localhost:3000/api/v1/locations/loc-1/state",);
    expect(calls[0]!.options.method,).toBe("PUT",);
    expect(calls[0]!.options.body,).toEqual({ weather: "sunny", time_of_day: "dusk", },);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok-1", },);
    expect(host.errors,).toEqual([],);
    const block = host.shown[0]!;
    expect(block,).toContain("Updated loc-1",);
    expect(block,).toContain("weather: sunny",);
    expect(block,).toContain("time_of_day: dusk",);
  });

  it("keeps the last duplicate key and values containing equals signs", async () => {
    setFetch(stubFetch,);
    payloads = { [LOC_PATH]: LOCATION_ROW, };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state loc-1 set atmosphere=one atmosphere=a=b",);
    expect(calls[0]!.options.body,).toEqual({ atmosphere: "a=b", },);
  });

  it("rejects unknown keys with usage and no fetch", async () => {
    setFetch(stubFetch,);
    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state loc-1 set foo=bar",);
    expect(calls,).toEqual([],);
    expect(host.errors[0],).toContain('Unknown key "foo"',);
    expect(host.errors[0],).toContain("Usage: /location-state",);
    expect(host.shown,).toEqual([],);
  });

  it("rejects empty values with usage and no fetch", async () => {
    setFetch(stubFetch,);
    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state loc-1 set weather=",);
    expect(calls,).toEqual([],);
    expect(host.errors[0],).toContain('Empty value for "weather"',);
    expect(host.errors[0],).toContain("Usage: /location-state",);
  });

  it("rejects missing assignments, malformed assignments, and bad verbs", async () => {
    setFetch(stubFetch,);
    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state loc-1 set",);
    await dispatchGameStateCommand(host, "/location-state loc-1 weather=sunny",);
    await dispatchGameStateCommand(host, "/location-state loc-1 set weather",);
    expect(calls,).toEqual([],);
    expect(host.errors.length,).toBe(3,);
    for (const error of host.errors) {
      expect(error,).toContain("Usage: /location-state",);
    }
  });

  it("reports 404 on read and update cleanly", async () => {
    setFetch(stubFetch,);
    failStatus = { [LOC_PATH]: 404, };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state loc-1",);
    await dispatchGameStateCommand(host, "/location-state loc-1 set weather=sunny",);
    expect(host.errors,).toEqual([
      "Location state not found: loc-1",
      "Location state not found: loc-1",
    ],);

    expect(host.shown,).toEqual([],);
  });

  it("reports permission and network errors via showError", async () => {
    setFetch(stubFetch,);
    failStatus = { [LOC_PATH]: 403, };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state loc-1",);
    expect(host.errors,).toEqual(["Location state failed: HTTP 403",],);

    failStatus = {};
    failUrls = { [LOC_PATH]: "socket down", };
    const updateHost = makeHost();
    await dispatchGameStateCommand(updateHost, "/location-state loc-1 set weather=sunny",);
    expect(updateHost.errors,).toEqual(["Location state update failed: socket down",],);
    expect(updateHost.shown,).toEqual([],);
  });

  it("encodes the location id in the request path", async () => {
    setFetch(stubFetch,);
    payloads = { "/api/v1/locations/a%2Fb/state": LOCATION_ROW, };
    const host = makeHost();
    await dispatchGameStateCommand(host, "/location-state a/b",);
    expect(calls[0]!.url,).toBe("http://localhost:3000/api/v1/locations/a%2Fb/state",);
    expect(host.errors,).toEqual([],);
  });
});
