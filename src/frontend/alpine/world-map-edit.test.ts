// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct coverage for the `zoneEditor` export: its own defaults and the
 * delete-confirm flow. Draft save paths are covered through `worldMapZones`
 * in world-map.test.ts; this file pins the export the coverage ratchet keys on.
 */
import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { zoneEditor, } from "./world-map-edit";
import type { MapWire, ZoneWire, } from "./world-map-edit";

// ── Mock ../fe-fetch (must precede importing ./world-map-edit) ──
type FetchFn = (url: string, init?: RequestInit,) => Response | Promise<Response>;
let fetchFn: FetchFn = async () => Response.json({ data: [], },);

if (ISOLATED) {
  mock.module("../fe-fetch", () => ({
    feFetch: ((url: string, init?: RequestInit,) => fetchFn(url, init,)) satisfies FetchFn,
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
const ZONE: ZoneWire = {
  id: "z1",
  name: "Forest",
  zoneType: "region",
  x: 1,
  y: 1,
  width: 3,
  height: 2,
  z: 0,
  locationId: null,
};

afterEach(() => {
  fetchFn = async () => Response.json({ data: [], },);
},);

describeOrSkip("zoneEditor", () => {
  test("starts with a closed form and no pending delete", () => {
    const s = zoneEditor();
    expect(s.worldId,).toBe("",);
    expect(s.groups,).toEqual([],);
    expect(s.draft,).toBeNull();
    expect(s.zoneTypes,).toContain("region",);
    expect(s.deleteConfirmId,).toBeNull();
    expect(s.deleting,).toBe(false,);
    expect(s.deleteError,).toBe(false,);
  });

  test("confirmDelete DELETEs the zone URL then re-reads the map", async () => {
    const calls: { url: string; method: string }[] = [];
    fetchFn = async (url, init,) => {
      calls.push({ url, method: init?.method ?? "GET", },);
      if (url.endsWith("/maps/m1/zones",)) { return Response.json({ data: [], },); }
      return new Response(null, { status: 204, },);
    };

    const s = zoneEditor();
    s.worldId = "w1";
    s.groups = [{ map: MAP, zones: [ZONE,], },];

    s.askDelete(ZONE.id,);
    expect(s.deleteConfirmId,).toBe("z1",);
    expect(calls,).toEqual([],);

    await s.confirmDelete(s.groups[0]!, ZONE,);
    expect(calls[0],).toEqual({ url: "/api/v1/worlds/w1/maps/m1/zones/z1", method: "DELETE", },);
    expect(s.groups[0]?.zones,).toEqual([],);
    expect(s.deleteConfirmId,).toBeNull();
    expect(s.deleteError,).toBe(false,);
  });
},);
