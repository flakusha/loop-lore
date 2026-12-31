// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for every game-location-api export (stubbed fetch seam). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import * as api from "./game-location-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
let failStatus: number | undefined;

/** Stub a bare-payload success while recording calls. */
function stub(payload: unknown,): void {
  calls.length = 0;
  failStatus = undefined;
  api.setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (failStatus !== undefined) {
        return Promise.resolve({
          ok: false,
          error: new Error("refused",),
          status: failStatus,
        },) as Promise<FetchResult<T>>;
      }

      return Promise.resolve({
        ok: true,
        data: payload,
        status: 200,
        headers: new Headers(),
      },) as Promise<FetchResult<T>>;
    },
  );
}

afterEach(() => {
  api.setFetch(safeFetch,);
  calls.length = 0;
  failStatus = undefined;
},);

describe("game-location-api scene", () => {
  it("loadGameState GETs the latest game state with auth and unwraps {data}", async () => {
    const latest = {
      messageId: "m1",
      createdAt: "2026-12-31T00:00:00Z",
      state: { grid: { width: 3, height: 2, }, entities: [], },
      analysis: null,
    };

    stub({ data: latest, binding: null, },);
    expect(await api.loadGameState({ chatId: "c/1", sessionToken: "tok", },),).toEqual({ ok: true, data: latest, },);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c%2F1/game-state",);
    expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);
    expect(calls[0]?.options.method,).toBe("GET",);
  });

  it("loadGameStateHistory GETs history rows with the limit param", async () => {
    stub({ data: [{ id: "g1", messageId: null, createdAt: "t1", },], },);
    const result = await api.loadGameStateHistory({ chatId: "c1", limit: 5, },);
    expect(result.ok && result.data.length,).toBe(1,);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1/game-states?limit=5",);
  });

  it("loadGameStateHistory defaults the limit to 20", async () => {
    stub([],);
    await api.loadGameStateHistory({ chatId: "c1", },);
    expect(calls[0]?.url,).toContain("limit=20",);
  });

  it("surfaces 404 with status for the scene-empty path", async () => {
    stub({},);
    failStatus = 404;
    const result = await api.loadGameState({ chatId: "c1", },);
    expect(result.ok,).toBe(false,);
    expect(result.ok === false && result.status,).toBe(404,);
  });
});

describe("game-location-api locations", () => {
  it("resolveChatLocationId reads current_location_id from the chat detail", async () => {
    stub({ current_location_id: "loc-9", },);
    expect(await api.resolveChatLocationId({ chatId: "c1", },),).toEqual({ ok: true, data: "loc-9", },);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1",);
  });

  it("resolveChatLocationId returns null when the chat has no location", async () => {
    stub({ current_location_id: null, },);
    expect(await api.resolveChatLocationId({ chatId: "c1", },),).toEqual({ ok: true, data: null, },);
  });

  it("loadLocationExplorer keeps locations and states slices", async () => {
    stub({
      data: {
        locations: [{ id: "l1", name: "Tavern", },],
        states: [{ id: "s1", location_id: "l1", },],
      },
    },);

    const result = await api.loadLocationExplorer({ worldId: "w/1", sessionToken: "tok", },);
    expect(result.ok && result.data.locations[0]?.id,).toBe("l1",);
    expect(result.ok && result.data.states[0]?.id,).toBe("s1",);
    expect(calls[0]?.url,).toContain("/api/v1/worlds/w%2F1/location-explorer",);
  });

  it("loadLocationDetails GETs the details payload", async () => {
    stub({ data: { id: "l1", name: "Tavern", connections: [], parent: null, }, },);
    const result = await api.loadLocationDetails({ worldId: "w1", locId: "l/1", },);
    expect(result.ok && result.data.name,).toBe("Tavern",);
    expect(calls[0]?.url,).toContain("/api/v1/worlds/w1/locations/l%2F1/details",);
  });

  it("loadLocationPath returns the breadcrumb rows", async () => {
    stub({ data: [{ id: "root", }, { id: "l1", },], },);
    const result = await api.loadLocationPath({ worldId: "w1", locId: "l1", },);
    expect(result.ok && result.data.map((r,) => r.id),).toEqual(["root", "l1",],);
    expect(calls[0]?.url,).toContain("/api/v1/worlds/w1/locations/l1/path",);
  });

  it("listLocationEdges returns edge rows", async () => {
    stub({ data: [{ id: "e1", from_id: "l1", to_id: "l2", mode: "walk", },], },);
    const result = await api.listLocationEdges({ worldId: "w1", locId: "l1", },);
    expect(result.ok && result.data[0]?.to_id,).toBe("l2",);
    expect(calls[0]?.url,).toContain("/api/v1/worlds/w1/locations/l1/edges",);
  });

  it("travelToLocation POSTs {toId, mode} and returns goldCharged", async () => {
    stub({ edgeId: "e1", actorId: "a1", toId: "l2", mode: "walk", goldCharged: 3, },);
    const result = await api.travelToLocation({
      worldId: "w1",
      locId: "l1",
      toId: "l2",
      mode: "walk",
      sessionToken: "tok",
    },);

    expect(result.ok && result.data.goldCharged,).toBe(3,);
    expect(calls[0]?.url,).toContain("/api/v1/worlds/w1/locations/l1/travel",);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ toId: "l2", mode: "walk", },);
  });
});
