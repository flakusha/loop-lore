// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Behavior tests for the world map zones read view: map/zone loading,
 * failure state, point picking against the real zone-at endpoint shape,
 * and SVG markup escaping.
 */
import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { worldMapZones, } from "./world-map";
import type { MapWire, WorldMapZonesState, } from "./world-map";

// ── Mock ../fe-fetch (must precede importing ./world-map) ──
type FetchFn = (url: string, init?: RequestInit,) => Response | Promise<Response>;
let fetchFn: FetchFn = async () => Response.json({},);

if (ISOLATED) {
  mock.module("../fe-fetch", () => ({
    feFetch: (async (url: string, init?: RequestInit,) => fetchFn(url, init,)) satisfies FetchFn,
    // Mirrors the real helper: the server reason from the carried body, else the fallback.
    getThrownErrorMessage: (error: unknown, fallback: string,) => {
      const body = (error as { body?: unknown } | null)?.body;
      if (typeof body === "object" && body !== null && ("error" in body || "message" in body)) {
        const message = "message" in body ? body.message : body.error;
        if (typeof message === "string" && message.trim() !== "") { return message; }
      }

      return fallback;
    },
  }),);
}

const MAP: MapWire = { id: "m1", name: "Overworld", width: 10, height: 6, map_type: "2d", };
const ZONE = {
  id: "z1",
  mapId: "m1",
  locationId: null,
  name: "Forest <1>",
  zoneType: "region",
  x: 1,
  y: 1,
  width: 3,
  height: 2,
  z: 0,
};

function state(): WorldMapZonesState {
  return worldMapZones("w1",) as WorldMapZonesState;
}

afterEach(() => {
  fetchFn = async () => Response.json({},);
},);

describeOrSkip("world-map-zones", () => {
  test("init loads maps and their zones into groups", async () => {
    fetchFn = (url,) => {
      if (url.endsWith("/maps",)) { return Response.json({ data: [MAP,], },); }
      if (url.endsWith("/maps/m1/zones",)) { return Response.json({ data: [ZONE,], },); }
      throw new Error(`unexpected url ${url}`,);
    };

    const s = state();
    await s.init();
    expect(s.loading,).toBe(false,);
    expect(s.loadError,).toBe(false,);
    expect(s.groups.length,).toBe(1,);
    expect(s.groups[0]?.zones[0]?.name,).toBe("Forest <1>",);
  });

  test("init surfaces a load error on non-2xx and network failure", async () => {
    fetchFn = async () => new Response("{}", { status: 500, },);
    const s = state();
    await s.init();
    expect(s.loadError,).toBe(true,);
    expect(s.loading,).toBe(false,);

    fetchFn = async () => {
      throw new TypeError("network down",);
    };

    const s2 = state();
    await s2.init();
    expect(s2.loadError,).toBe(true,);
  });

  test("svgInner escapes zone names and sizes the surface", () => {
    const s = state();
    const inner = s.svgInner({ map: MAP, zones: [ZONE,], },);
    expect(inner,).toContain("Forest &lt;1&gt;",);
    expect(inner,).not.toContain("Forest <1>",);
    expect(inner,).toContain('width="10"',);
  });

  test("svgInner neutralizes non-numeric geometry from the API", () => {
    const s = state();
    const hostileZone = {
      ...ZONE,
      x: '1" onload="alert(1)',
      y: Number.NaN,
      width: -5,
      height: Number.POSITIVE_INFINITY,
    };

    const hostileMap = { ...MAP, width: '10" onload="alert(1)', height: undefined, };

    const inner = s.svgInner({ map: hostileMap, zones: [hostileZone,], } as never,);

    expect(inner,).not.toContain("onload",);
    expect(inner,).not.toContain("NaN",);
    expect(inner,).not.toContain("Infinity",);
    expect(inner,).toContain('x="0"',);
  });

  test("pick resolves the zone at the clicked tile", async () => {
    let queried = "";
    fetchFn = async (url,) => {
      queried = url;
      return Response.json({ data: ZONE, },);
    };

    const s = state();
    const target = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60, }), };
    await s.pick(
      { clientX: 25, clientY: 30, currentTarget: target, } as unknown as MouseEvent,
      { map: MAP, zones: [], },
    );

    expect(queried,).toContain("/maps/m1/zone-at?x=2&y=3&z=0",);
    expect(s.resolvedMap,).toBe("Overworld",);
    expect(s.resolvedZone,).toBe("Forest <1>",);
    expect(s.resolveError,).toBe(false,);
  });

  test("pick ignores a slow earlier resolve arriving after a newer pick", async () => {
    let releaseSlow: (res: Response,) => void = () => {};
    const slow = new Promise<Response>((resolve,) => {
      releaseSlow = resolve;
    },);

    let calls = 0;
    fetchFn = async () => {
      calls++;
      return calls === 1 ? slow : Response.json({ data: { ...ZONE, name: "FastZone", }, },);
    };

    const s = state();
    const target = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60, }), };
    const group = { map: MAP, zones: [], };
    const stalePick = s.pick({ clientX: 25, clientY: 30, currentTarget: target, } as unknown as MouseEvent, group,);
    await s.pick({ clientX: 35, clientY: 30, currentTarget: target, } as unknown as MouseEvent, group,);
    releaseSlow(Response.json({ data: { ...ZONE, name: "SlowZone", }, },),);
    await stalePick;

    expect(s.resolvedZone,).toBe("FastZone",);
  });

  test("pick reports off-map and error picks", async () => {
    fetchFn = async () => Response.json({ data: null, },);
    const s = state();
    const target = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60, }), };
    const ev = { clientX: 0, clientY: 0, currentTarget: target, } as unknown as MouseEvent;
    await s.pick(ev, { map: MAP, zones: [], },);
    expect(s.resolvedZone,).toBeNull();
    expect(s.resolveError,).toBe(false,);

    fetchFn = async () => new Response("{}", { status: 500, },);
    await s.pick(ev, { map: MAP, zones: [], },);
    expect(s.resolveError,).toBe(true,);

    fetchFn = async () => {
      throw new TypeError("network down",);
    };

    await s.pick(ev, { map: MAP, zones: [], },);
    expect(s.resolveError,).toBe(true,);
  });

  test("startCreate then saveDraft POSTs an integer rect and re-reads the map", async () => {
    const writes: { url: string; body: Record<string, unknown> }[] = [];
    let zonesReads = 0;
    fetchFn = async (url, init,) => {
      if (url.includes("/locations",)) { return Response.json({ data: [{ id: "loc-a", name: "Tavern", },], },); }
      if (url.endsWith("/maps/m1/zones",)) {
        if (init?.method === "POST") {
          writes.push({ url, body: JSON.parse(String(init.body,),), },);
          return Response.json({ id: "z2", }, { status: 201, },);
        }

        zonesReads++;
        return Response.json({ data: [ZONE, { ...ZONE, id: "z2", name: "Keep", },], },);
      }

      throw new Error(`unexpected url ${url}`,);
    };

    const s = state();
    s.groups = [{ map: MAP, zones: [ZONE,], },];
    s.startCreate(s.groups[0]!,);
    expect(s.draft?.zoneId,).toBeNull();
    if (s.draft) { s.draft.name = "Keep"; }
    await s.saveDraft();

    expect(writes,).toEqual([{
      url: "/api/v1/worlds/w1/maps/m1/zones",
      body: { name: "Keep", zoneType: "region", x: 0, y: 0, width: 1, height: 1, z: 0, locationId: null, },
    },],);

    expect(zonesReads,).toBe(1,);
    expect(s.groups[0]?.zones.map((zone,) => zone.id),).toEqual(["z1", "z2",],);
    expect(s.draft,).toBeNull();
    expect(s.saveError,).toBe(false,);
  });

  test("startEdit then saveDraft PUTs the existing zone", async () => {
    const writes: { url: string; body: Record<string, unknown> }[] = [];
    fetchFn = async (url, init,) => {
      if (url.includes("/locations",)) { return Response.json({ data: [], },); }
      if (init?.method === "PUT") {
        writes.push({ url, body: JSON.parse(String(init.body,),), },);
        return Response.json({ id: "z1", },);
      }

      if (url.endsWith("/maps/m1/zones",)) { return Response.json({ data: [{ ...ZONE, width: 4, },], },); }
      throw new Error(`unexpected url ${url}`,);
    };

    const s = state();
    s.groups = [{ map: MAP, zones: [ZONE,], },];
    s.startEdit(s.groups[0]!, ZONE,);
    expect(s.draft?.zoneId,).toBe("z1",);
    await s.saveDraft();

    expect(writes[0]?.url,).toBe("/api/v1/worlds/w1/maps/m1/zones/z1",);
    expect(writes[0]?.body,).toEqual({
      name: "Forest <1>",
      zoneType: "region",
      x: 1,
      y: 1,
      width: 3,
      height: 2,
      z: 0,
      locationId: null,
    },);

    expect(s.groups[0]?.zones[0]?.width,).toBe(4,);
  });

  test("a rect field that is not a whole number never reaches the server", async () => {
    const writes: string[] = [];
    fetchFn = async (url, init,) => {
      if (init?.method !== undefined) { writes.push(`${init.method} ${url}`,); }
      return Response.json({ data: [], },);
    };

    const s = state();
    s.groups = [{ map: MAP, zones: [], },];
    s.startCreate(s.groups[0]!,);
    if (s.draft) { s.draft.width = "2.5"; }
    await s.saveDraft();

    expect(s.invalidRect,).toBe(true,);
    expect(writes,).toEqual([],);
    expect(s.draft,).not.toBeNull();
  });

  test("a refused save keeps the form open and shows the server reason", async () => {
    fetchFn = async (url, init,) => {
      if (url.includes("/locations",)) { return Response.json({ data: [], },); }
      if (init?.method === "POST") {
        const failure = new Error("Forbidden",) as Error & { body?: unknown };
        failure.body = { error: "World owner required", };
        throw failure;
      }

      throw new Error(`unexpected url ${url}`,);
    };

    const s = state();
    s.groups = [{ map: MAP, zones: [], },];
    s.startCreate(s.groups[0]!,);
    await s.saveDraft();

    expect(s.saveError,).toBe(true,);
    expect(s.saveMessage,).toBe("World owner required",);
    expect(s.draft,).not.toBeNull();

    s.cancelDraft();
    expect(s.draft,).toBeNull();
    expect(s.saveError,).toBe(false,);
    expect(s.saveMessage,).toBeNull();
  });

  test("delete waits for the confirming click, then re-reads the map", async () => {
    const calls: { url: string; method: string }[] = [];
    fetchFn = async (url, init,) => {
      calls.push({ url, method: init?.method ?? "GET", },);
      if (url.endsWith("/maps/m1/zones",)) { return Response.json({ data: [], },); }
      return new Response(null, { status: 204, },);
    };

    const s = state();
    s.groups = [{ map: MAP, zones: [ZONE,], },];

    s.askDelete(ZONE.id,);
    expect(s.deleteConfirmId,).toBe("z1",);
    expect(calls,).toEqual([],);

    await s.confirmDelete(s.groups[0]!, ZONE,);
    expect(calls[0],).toEqual({ url: "/api/v1/worlds/w1/maps/m1/zones/z1", method: "DELETE", },);
    expect(s.groups[0]?.zones,).toEqual([],);
    expect(s.deleteConfirmId,).toBeNull();
    expect(s.deleteError,).toBe(false,);

    s.askDelete(ZONE.id,);
    s.cancelDelete();
    expect(s.deleteConfirmId,).toBeNull();
    expect(calls.length,).toBe(2,);
  });
},);
