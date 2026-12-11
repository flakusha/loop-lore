// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for frontend/alpine/game-canvas/zones.ts — chat world reads and the
 * zone layer fetch, with the world-route fetch mocked out (no network).
 */
import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";

const apiFetchMock = mock(async (_url: string, _init?: RequestInit,) => new Response(null, { status: 404, },));

// ISOLATED-only: mock.module is process-global and poisons later files.
if (ISOLATED) {
  mock.module("../htmx", () => ({ apiFetch: apiFetchMock, }),);
}

// A static import would evaluate the module before the mock.module registration.
const { fetchMapZones, loadZoneLayer, readChatWorld, } = await import("./zones");

const realAlpine = (globalThis as Record<string, unknown>).Alpine;

function okZones() {
  return new Response(
    JSON.stringify({ data: [{ id: "z1", name: "Gate", x: 0, y: 0, width: 2, height: 2, locationId: null, },], },),
    {
      status: 200,
      headers: { "Content-Type": "application/json", },
    },
  );
}

afterEach(() => {
  (globalThis as Record<string, unknown>).Alpine = realAlpine;
  apiFetchMock.mockClear();
  apiFetchMock.mockImplementation(async (_url: string, _init?: RequestInit,) => new Response(null, { status: 404, },));
},);

describeOrSkip("readChatWorld", () => {
  test("is unbound without the Alpine chat store", () => {
    delete (globalThis as Record<string, unknown>).Alpine;
    expect(readChatWorld(),).toEqual({ worldId: null, locationId: null, },);
  });

  test("reads the world and location ids from the chat store", () => {
    (globalThis as Record<string, unknown>).Alpine = {
      store: (name: string,) =>
        name === "chat" ? { currentChat: { world_id: "w1", current_location_id: "l1", }, } : undefined,
    };

    expect(readChatWorld(),).toEqual({ worldId: "w1", locationId: "l1", },);
  });

  test("ignores non-string ids", () => {
    (globalThis as Record<string, unknown>).Alpine = {
      store: () => ({ currentChat: { world_id: 7, }, }),
    };

    expect(readChatWorld(),).toEqual({ worldId: null, locationId: null, },);
  });
},);

describeOrSkip("fetchMapZones", () => {
  test("hits the map zones route and returns the zones", async () => {
    apiFetchMock.mockImplementation(async () => okZones());
    const zones = await fetchMapZones("w 1", "m/2", () => false,);
    expect(zones,).toEqual([{ id: "z1", name: "Gate", x: 0, y: 0, width: 2, height: 2, locationId: null, },],);
    const [url, init,] = apiFetchMock.mock.calls[0] ?? [];
    expect(url,).toBe("/api/v1/worlds/w%201/maps/m%2F2/zones",);
    expect((init?.headers as unknown as Record<string, string>).Accept,).toBe("application/json",);
  });

  test("keeps the last good layer on a failed read", async () => {
    expect(await fetchMapZones("w1", "m1", () => false,),).toBeNull();
  });

  test("drops a late response after a swap", async () => {
    apiFetchMock.mockImplementation(async () => okZones());
    expect(await fetchMapZones("w1", "m1", () => true,),).toBeNull();
  });

  test("drops a body without a zone list", async () => {
    apiFetchMock.mockImplementation(async () => new Response("{}", { status: 200, },));
    expect(await fetchMapZones("w1", "m1", () => false,),).toBeNull();
  });

  test("drops a thrown fetch", async () => {
    apiFetchMock.mockImplementation(async () => {
      throw new Error("down",);
    },);

    expect(await fetchMapZones("w1", "m1", () => false,),).toBeNull();
  });
},);

describeOrSkip("loadZoneLayer", () => {
  test("draws nothing when the state has no map binding", async () => {
    expect(await loadZoneLayer({}, () => false,),).toEqual([],);
    expect(apiFetchMock.mock.calls.length,).toBe(0,);
  });

  test("keeps the last good layer when no world is bound", async () => {
    delete (globalThis as Record<string, unknown>).Alpine;
    expect(await loadZoneLayer({ mapId: "m1", }, () => false,),).toBeNull();
    expect(apiFetchMock.mock.calls.length,).toBe(0,);
  });

  test("delegates a bound map to the zones route", async () => {
    (globalThis as Record<string, unknown>).Alpine = {
      store: () => ({ currentChat: { world_id: "w1", current_location_id: "l1", }, }),
    };

    apiFetchMock.mockImplementation(async () => okZones());
    const zones = await loadZoneLayer({ mapId: "m1", }, () => false,);
    expect(zones?.length,).toBe(1,);
    expect(String(apiFetchMock.mock.calls[0]?.[0] ?? "",),).toContain("/api/v1/worlds/w1/maps/m1/zones",);
  });
},);
