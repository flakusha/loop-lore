// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Dispatch tests for /scene, /locate, /travel (both fetch seams stubbed). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setGameFetch, } from "../game-location-api";
import { setFetch as setRpgFetch, } from "../rpg-world-api";
import {
  dispatchGameLocationCommand,
  GAME_LOCATION_COMMANDS,
  LOCATION_FEED_CAP,
  renderGameStateHistory,
  renderLocationDetails,
  renderLocationEdges,
  renderLocationFeed,
  renderLocationPath,
  renderScene,
  renderSceneGrid,
} from "./game-location-commands";
import type { ChatHost, ChatMessage, } from "./types";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
const messages: ChatMessage[] = [];
const errors: string[] = [];
let failScene = false;
let currentLocation: string | null = "loc-1";

/** Route stubbed responses by URL (game-location seam). */
function stubAll(): void {
  calls.length = 0;
  setGameFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (failScene && url.includes("/game-state",)) {
        return Promise.resolve({
          ok: false,
          error: new Error("Game state not found",),
          status: 404,
        },) as Promise<FetchResult<T>>;
      }

      let data: unknown = {};
      if (url.endsWith("/chats/c1",)) { data = { current_location_id: currentLocation, }; }
      else if (url.includes("/game-states",)) {
        data = {
          data: [{ id: "g2", messageId: null, createdAt: "2026-12-31T01:00:00Z", }, {
            id: "g1",
            messageId: null,
            createdAt: "2026-12-31T00:00:00Z",
          },],
        };
      } else if (url.endsWith("/game-state",)) {
        data = {
          data: {
            messageId: "m1",
            createdAt: "2026-12-31T01:00:00Z",
            state: {
              grid: { width: 4, height: 2, },
              caption: "A tavern common room",
              entities: [
                { id: "pc", name: "Aria", kind: "pc", x: 1, y: 0, },
                { id: "gob", name: "Goblin", kind: "enemy", x: 3, y: 1, },
              ],
              items: [{ id: "key", name: "Brass key", x: 1, y: 0, }, { id: "cup", name: "Cup", x: 2, y: 1, },],
            },
            analysis: {
              movements: [{ entityId: "pc", from: { x: 0, y: 0, }, to: { x: 1, y: 0, }, },],
              added: ["gob",],
              removed: ["old",],
            },
          },
          binding: null,
        };
      } else if (url.includes("/location-explorer",)) {
        data = {
          data: {
            locations: [
              { id: "loc-1", name: "Kingdom", kind: "region", parent_location_id: null, },
              { id: "loc-2", name: "Tavern", kind: "building", parent_location_id: "loc-1", },
            ],
            states: [],
          },
        };
      } else if (url.endsWith("/details",)) {
        data = {
          data: {
            id: "loc-2",
            name: "Tavern",
            kind: "building",
            description: "Warm and loud.",
            parent: { id: "loc-1", name: "Kingdom", },
            connections: [{ id: "loc-1", name: "Kingdom", },],
            state: { time_of_day: "night", weather: "rain", },
          },
        };
      } else if (url.endsWith("/path",)) {
        data = { data: [{ id: "loc-1", }, { id: "loc-2", },], };
      } else if (url.endsWith("/edges",)) {
        data = {
          data: [{ id: "e1", from_id: "loc-1", to_id: "loc-2", mode: "walk", game_hours: 2, cost: { gold: 3, }, },],
        };
      } else if (url.endsWith("/travel",)) {
        data = { edgeId: "e1", actorId: "a1", toId: "loc-2", mode: "walk", goldCharged: 3, };
      }

      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },
  );

  // rpg-world seam: only getChatWorldId (/chats/:id) is used by these commands.
  setRpgFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      const data: unknown = url.endsWith("/chats/c1",) ? { world_id: "w1", } : {};
      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },
  );
}

function host(): ChatHost {
  return {
    requestRender: () => {},
    chatId: "c1",
    messages,
    isSending: false,
    sessionToken: "tok",
    sendTimeoutMs: 1000,
    addMessage: (m,) => {
      messages.push(m,);
    },
    setMessages: () => {},
    scrollToBottom: () => {},
    showTyping: () => {},
    hideTyping: () => {},
    showError: (e,) => {
      errors.push(e,);
    },
  } as ChatHost;
}

afterEach(() => {
  setGameFetch(safeFetch,);
  setRpgFetch(safeFetch,);
  calls.length = 0;
  messages.length = 0;
  errors.length = 0;
  failScene = false;
  currentLocation = "loc-1";
},);

describe("GAME_LOCATION_COMMANDS", () => {
  it("declares scene, locate and travel descriptors", () => {
    expect(GAME_LOCATION_COMMANDS.map((c,) => c.name),).toEqual(["scene", "locate", "travel",],);
    expect(GAME_LOCATION_COMMANDS.map((c,) => c.descriptionKey),).toEqual([
      "commands.scene",
      "commands.locate",
      "commands.travel",
    ],);
  });
});

describe("render helpers", () => {
  it("renderSceneGrid puts entity initials and item markers at their cells", () => {
    const grid = renderSceneGrid({
      grid: { width: 4, height: 2, },
      entities: [
        { id: "pc", name: "Aria", kind: "pc", x: 1, y: 0, },
        { id: "gob", name: "Goblin", kind: "enemy", x: 3, y: 1, },
      ],
      items: [{ id: "key", name: "Brass key", x: 1, y: 0, }, { id: "cup", name: "Cup", x: 2, y: 1, },],
    },);

    expect(grid.split("\n",),).toEqual([".#..", "..*G",],);
  });

  it("renderScene includes caption, legend and analysis movement lines", () => {
    const text = renderScene({
      messageId: "m1",
      createdAt: "t",
      state: {
        grid: { width: 2, height: 1, },
        caption: "Gatehouse",
        entities: [{ id: "pc", name: "Aria", kind: "pc", x: 1, y: 0, },],
        items: [],
      },
      analysis: {
        movements: [{ entityId: "pc", from: { x: 0, y: 0, }, to: { x: 1, y: 0, }, },],
        added: ["pc",],
        removed: ["ghost",],
      },
    },);

    expect(text,).toContain("Scene: Gatehouse",);
    expect(text,).toContain(".A",);
    expect(text,).toContain("Aria (1,0)",);
    expect(text,).toContain("Aria: (0,0) -> (1,0)",);
    expect(text,).toContain("- ghost",);
  });

  it("renderGameStateHistory lists timestamps and notes metadata-only", () => {
    const text = renderGameStateHistory([{ id: "g1", createdAt: "2026-12-31", },],);
    expect(text,).toContain("1. 2026-12-31 g1",);
    expect(text.toLowerCase(),).toContain("metadata only",);
    expect(renderGameStateHistory([],),).toContain("No scene history",);
  });

  it("renderLocationFeed numbers rows with kind/parent and notes the 500 cap", () => {
    const rows = Array.from({ length: LOCATION_FEED_CAP, }, (_, i,) => ({
      id: `l${i}`,
      name: `Loc ${i}`,
      kind: "building",
      parent_location_id: "root",
    }),);

    const text = renderLocationFeed(rows,);
    expect(text.split("\n",)[0],).toContain("1. Loc 0 (building) — parent: root [l0]",);
    expect(text,).toContain(`First ${LOCATION_FEED_CAP} locations`,);
    expect(renderLocationFeed([],),).toContain("No locations",);
  });

  it("renderLocationPath joins feed names with id fallback", () => {
    const names = new Map([["a", "Kingdom",],],);
    expect(renderLocationPath([{ id: "a", }, { id: "b", name: "Town", }, { id: "c", },], names,),).toBe(
      "Kingdom > Town > c",
    );
  });

  it("renderLocationDetails shows parent, connections, state and breadcrumb", () => {
    const text = renderLocationDetails({
      id: "l2",
      name: "Tavern",
      description: "Warm.",
      parent: { id: "l1", name: "Kingdom", },
      connections: [{ id: "l1", name: "Kingdom", },],
      state: { weather: "rain", },
    }, "Kingdom > Tavern",);

    expect(text,).toContain("Tavern [l2]",);
    expect(text,).toContain("Parent: Kingdom",);
    expect(text,).toContain("Connected: Kingdom",);
    expect(text,).toContain("State: rain",);
    expect(text,).toContain("Path: Kingdom > Tavern",);
  });

  it("renderLocationEdges renders direction, mode, hours and cost", () => {
    expect(renderLocationEdges([{ from_id: "a", to_id: "b", mode: "walk", game_hours: 2, cost: { gold: 1, }, },],),)
      .toContain("a -> b (walk) 2h",);

    expect(renderLocationEdges([],),).toBe("No edges from here.",);
  });
});

describe("dispatchGameLocationCommand", () => {
  it("ignores unrelated text", async () => {
    stubAll();
    expect(await dispatchGameLocationCommand(host(), "hello",),).toBe(false,);
    expect(await dispatchGameLocationCommand(host(), "/dance",),).toBe(false,);
    expect(calls.length,).toBe(0,);
  });

  it("/scene renders the grid, caption and movements", async () => {
    stubAll();
    expect(await dispatchGameLocationCommand(host(), "/scene",),).toBe(true,);
    const text = messages.map((m,) => m.content).join("\n",);
    expect(text,).toContain("Scene: A tavern common room",);
    expect(text,).toContain(".#..",);
    expect(text,).toContain("Aria: (0,0) -> (1,0)",);
    expect(errors,).toEqual([],);
  });

  it("/scene on 404 reports no scene state yet as an inline row", async () => {
    stubAll();
    failScene = true;
    expect(await dispatchGameLocationCommand(host(), "/scene",),).toBe(true,);
    expect(messages.map((m,) => m.content),).toEqual([
      expect.stringContaining("No scene state here yet",),
    ],);

    expect(errors,).toEqual([],);
  });

  it("/scene history lists timestamps with the metadata-only note", async () => {
    stubAll();
    expect(await dispatchGameLocationCommand(host(), "/scene history",),).toBe(true,);
    const text = messages.map((m,) => m.content).join("\n",);
    expect(text,).toContain("2026-12-31T01:00:00Z g2",);
    expect(text.toLowerCase(),).toContain("metadata only",);
  });

  it("/locate lists the explorer feed numbered", async () => {
    stubAll();
    expect(await dispatchGameLocationCommand(host(), "/locate",),).toBe(true,);
    const text = messages.map((m,) => m.content).join("\n",);
    expect(text,).toContain("1. Kingdom (region) [loc-1]",);
    expect(text,).toContain("2. Tavern (building) — parent: Kingdom [loc-2]",);
    expect(calls.some((c,) => c.url.includes("/worlds/w1/location-explorer",)),).toBe(true,);
  });

  it("/locate <id> shows details with a feed-resolved breadcrumb", async () => {
    stubAll();
    expect(await dispatchGameLocationCommand(host(), "/locate loc-2",),).toBe(true,);
    const text = messages.map((m,) => m.content).join("\n",);
    expect(text,).toContain("Tavern [loc-2]",);
    expect(text,).toContain("Path: Kingdom > Tavern",);
    expect(calls.some((c,) => c.url.includes("/locations/loc-2/details",)),).toBe(true,);
    expect(calls.some((c,) => c.url.includes("/locations/loc-2/path",)),).toBe(true,);
  });

  it("/locate edges uses the chat current location", async () => {
    stubAll();
    expect(await dispatchGameLocationCommand(host(), "/locate edges",),).toBe(true,);
    expect(calls.some((c,) => c.url.includes("/locations/loc-1/edges",)),).toBe(true,);
    expect(messages.map((m,) => m.content),).toEqual([expect.stringContaining("loc-1 -> loc-2 (walk) 2h",),],);
  });

  it("/locate edges without a current location is a usage error", async () => {
    stubAll();
    currentLocation = null;
    expect(await dispatchGameLocationCommand(host(), "/locate edges",),).toBe(true,);
    expect(errors.join(" ",),).toContain("Usage: /locate edges",);
    expect(calls.some((c,) => c.url.includes("/edges",)),).toBe(false,);
  });

  it("/travel without confirm makes no fetch and shows usage", async () => {
    stubAll();
    expect(await dispatchGameLocationCommand(host(), "/travel loc-2 walk",),).toBe(true,);
    expect(errors.join(" ",),).toContain("Usage: /travel <toId> <mode> confirm",);
    expect(calls.length,).toBe(0,);
  });

  it("/travel confirm posts travel from the current location and reports goldCharged", async () => {
    stubAll();
    expect(await dispatchGameLocationCommand(host(), "/travel loc-2 walk confirm",),).toBe(true,);
    const travel = calls.find((c,) => c.url.includes("/travel",));
    expect(travel?.url,).toContain("/worlds/w1/locations/loc-1/travel",);
    expect(travel?.options.method,).toBe("POST",);
    expect(travel?.options.body,).toEqual({ toId: "loc-2", mode: "walk", },);
    expect(messages.map((m,) => m.content),).toEqual([
      expect.stringContaining("gold charged: 3",),
    ],);
  });
});
