// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { worldLocations, } from "./world-locations";
import type { WorldEditState, } from "./world-types";

// Bare-global apiFetch/showToast/confirm pattern (mirrors world-items.test.ts):
// world-locations.ts has no htmx import, so stub the globals directly.
const g = globalThis as unknown as {
  apiFetch?: (url: string | URL, opts?: RequestInit,) => Promise<Response>;
  showToast?: (...args: unknown[]) => void;
};

const originalApiFetch = g.apiFetch;
const originalShowToast = g.showToast;
const originalConfirm = globalThis.confirm;

let fetchCalls: { url: string; opts?: RequestInit }[] = [];
let fetchHandler: ((url: string, opts?: RequestInit,) => Response | Promise<Response>) | null = null;
let toasts: { type: string; message: string }[] = [];

/** Mirror feFetch's real throwing contract on non-2xx responses. */
async function throwOnNon2xx(res: Response,): Promise<Response> {
  if (res.ok) { return res; }
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text,);
  } catch {
    // plain-text error body
  }

  const error = Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
  throw error;
}

function ctx(overrides?: Partial<WorldEditState>,): WorldEditState {
  return {
    ...(worldLocations as unknown as WorldEditState),
    worldId: "w1",
    ...overrides,
  } as WorldEditState;
}

function mockFetch(status: number, body: unknown = {},): void {
  fetchHandler = () => Response.json(body, { status, },);
}

beforeEach(() => {
  fetchCalls = [];
  fetchHandler = null;
  toasts = [];
  g.apiFetch = async (url: string | URL, opts?: RequestInit,) => {
    fetchCalls.push({ url: String(url,), opts, },);
    const res = fetchHandler
      ? await fetchHandler(String(url,), opts ?? {},)
      : new Response("{}", { status: 500, },);

    return throwOnNon2xx(res,);
  };

  g.showToast = (...args: unknown[]) => {
    toasts.push({ type: String(args[0],), message: String(args[1],), },);
  };

  globalThis.confirm = () => true;
},);

afterEach(() => {
  fetchHandler = null;
  g.apiFetch = originalApiFetch;
  g.showToast = originalShowToast;
  globalThis.confirm = originalConfirm;
},);

describe("worldLocations.loadLocations", () => {
  test("maps rows and marks loaded", async () => {
    mockFetch(200, {
      data: [{ id: "l1", name: "Town", description: "hub", parent_location_id: null, connections: ["l2",], },],
    },);

    const c = ctx();
    await c.loadLocations();
    expect(c.locations,).toHaveLength(1,);
    expect(c.locations[0],).toMatchObject({ id: "l1", name: "Town", },);
    expect((c.locations[0] as unknown as { connections: unknown[] }).connections,).toEqual(["l2",],);
    expect(c.locationsLoaded,).toBe(true,);
    expect(c.loadingLocations,).toBe(false,);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/locations",);
  });

  test("defaults missing connections to empty list", async () => {
    mockFetch(200, { data: [{ id: "l1", name: "Town", description: null, parent_location_id: null, },], },);
    const c = ctx();
    await c.loadLocations();
    expect((c.locations[0] as unknown as { connections: unknown[] }).connections,).toEqual([],);
  });

  test("keeps stale rows and sets locationsError on failure", async () => {
    mockFetch(500, {},);
    const c = ctx({ locationsError: "stale", },);
    await c.loadLocations();
    expect(c.locations,).toHaveLength(0,);
    expect(c.locationsLoaded,).toBe(false,);
    expect(c.loadingLocations,).toBe(false,);
    expect(c.locationsError,).toBe("Failed to load",);
  });

  test("tolerates malformed payloads", async () => {
    mockFetch(200, { data: null, },);
    const c = ctx();
    await c.loadLocations();
    expect(c.locations,).toEqual([],);
    expect(c.locationsError,).toBe("",);
  });

  test("clears selection and sets an error on failed load", async () => {
    mockFetch(500, { error: "boom", },);
    const c = ctx({ selectedLocationIds: ["l1",], selectionAnchor: "l1", },);
    await c.loadLocations();
    expect(c.locationsError,).toBe("Failed to load",);
    expect(c.selectedLocationIds,).toEqual([],);
    expect(c.selectionAnchor,).toBeNull();
  });

  test("a world switch during an in-flight load leaves the new world untouched", async () => {
    let resolveFetch!: (res: Response,) => void;
    fetchHandler = () =>
      new Promise<Response>((res,) => {
        resolveFetch = res;
      },);

    const c = ctx();
    const pending = c.loadLocations();
    c.worldId = "w2";
    c.selectedLocationIds = ["new-loc",];
    c.loadingLocations = false;
    c.locationsError = "";
    resolveFetch(
      Response.json({ data: [{ id: "stale", name: "Old", description: null, parent_location_id: null, },], },),
    );

    await pending;

    expect(c.locations,).toEqual([],);
    expect(c.selectedLocationIds,).toEqual(["new-loc",],);
    expect(c.locationsError,).toBe("",);
    expect(c.loadingLocations,).toBe(false,);
  });

  test("clears locationsError on a successful load", async () => {
    mockFetch(200, { data: [], },);
    const c = ctx({ locationsError: "Failed to load", },);
    await c.loadLocations();
    expect(c.locationsError,).toBe("",);
  });
});

describe("worldLocations.addLocation", () => {
  test("ignores blank names", async () => {
    const c = ctx({ newLocName: "   ", },);
    await c.addLocation();
    expect(fetchCalls,).toHaveLength(0,);
  });

  test("POSTs the form and reloads", async () => {
    mockFetch(201, { id: "l2", },);
    const c = ctx({ newLocName: "Tavern", newLocDesc: "cozy", newLocParentId: "l1", newLocConnections: ["l1",], },);
    await c.addLocation();
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/locations",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toMatchObject({
      name: "Tavern",
      parentLocationId: "l1",
    },);

    expect(c.newLocName,).toBe("",);
    expect(c.newLocConnections,).toEqual([],);
  });

  test("surfaces server errors without clearing the form", async () => {
    mockFetch(400, { error: "bad", },);
    const c = ctx({ newLocName: "Tavern", },);
    await c.addLocation();
    expect(c.newLocName,).toBe("Tavern",);
    expect(toasts,).toEqual([{ type: "error", message: "bad", },],);
  });
});

describe("worldLocations.expandLoc", () => {
  const loc = { id: "l1", name: "Town", description: "hub", parent_location_id: null, };

  test("expands and populates edit fields", () => {
    const c = ctx({ locations: [loc,], expandedLoc: "", editLocName: "", editLocDesc: "", },);
    c.expandLoc("l1",);
    expect(c.expandedLoc,).toBe("l1",);
    expect(c.editLocName,).toBe("Town",);
    expect(c.editLocDesc,).toBe("hub",);
  });

  test("collapses when the same location is toggled", () => {
    const c = ctx({ locations: [loc,], expandedLoc: "l1", },);
    c.expandLoc("l1",);
    expect(c.expandedLoc,).toBe("",);
  });

  test("expanding an unknown id clears nothing and sets the id", () => {
    const c = ctx({ locations: [loc,], expandedLoc: "", editLocName: "keep", },);
    c.expandLoc("missing",);
    expect(c.expandedLoc,).toBe("missing",);
    expect(c.editLocName,).toBe("keep",);
  });

  test("null descriptions become empty strings", () => {
    const c = ctx({
      locations: [{ id: "l1", name: "Town", description: null, parent_location_id: null, },],
      expandedLoc: "",
      editLocDesc: "old",
    },);

    c.expandLoc("l1",);
    expect(c.editLocDesc,).toBe("",);
  });
});

describe("worldLocations.saveLocation", () => {
  test("PUTs trimmed fields and updates the local row", async () => {
    mockFetch(200, {},);
    const c = ctx({
      locations: [{ id: "l1", name: "Town", description: "hub", parent_location_id: null, },],
      expandedLoc: "l1",
      editLocName: "  New Town  ",
      editLocDesc: "  ",
    },);

    await c.saveLocation("l1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/locations/l1",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toEqual({
      name: "New Town",
      description: null,
    },);

    expect(c.locations[0]!.name,).toBe("New Town",);
    expect(c.expandedLoc,).toBe("",);
  });

  test("handles unicode names", async () => {
    mockFetch(200, {},);
    const c = ctx({
      locations: [{ id: "l1", name: "x", description: null, parent_location_id: null, },],
      expandedLoc: "l1",
      editLocName: "酒場・影",
      editLocDesc: "灯り",
    },);

    await c.saveLocation("l1",);
    expect(c.locations[0]!.name,).toBe("酒場・影",);
  });
});

describe("worldLocations.deleteLocation", () => {
  test("DELETEs and reloads", async () => {
    mockFetch(200, { data: [], },);
    const c = ctx();
    await c.deleteLocation("l1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/locations/l1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("DELETE",);
  });

  test("aborts when confirm is declined", async () => {
    globalThis.confirm = () => false;
    const c = ctx();
    await c.deleteLocation("l1",);
    expect(fetchCalls,).toHaveLength(0,);
  });

  test("toasts the server error on a non-2xx DELETE", async () => {
    mockFetch(403, { error: "Forbidden world", },);
    const toasts: { type: string; message: string }[] = [];
    g.showToast = (...args: unknown[]) => {
      toasts.push({ type: String(args[0],), message: String(args[1],), },);
    };

    const c = ctx();
    await c.deleteLocation("l1",);

    expect(toasts,).toEqual([{ type: "error", message: "Forbidden world", },],);
  });
});

describe("worldLocations.filterLocations", () => {
  const shimDocument = globalThis.document;

  /**
   * @param searchValue
   * @param cards
   */
  function stubDom(searchValue: string | null, cards: { name: string; desc: string }[],) {
    const elements = cards.map((c,) => ({
      style: {} as Record<string, string>,
      querySelector: (sel: string,) => {
        if (sel === ".location-name") { return { textContent: c.name, }; }
        if (sel === ".location-desc") { return { textContent: c.desc, }; }
        return null;
      },
    }));

    (globalThis as any).document = {
      querySelector: (sel: string,) => {
        if (sel === "#location-search") { return searchValue === null ? null : { value: searchValue, }; }
        if (sel === "#location-list") { return { querySelector: () => null, append: () => {}, }; }
        return null;
      },
      querySelectorAll: () => elements,
      createElement: (tag: string,) => ({
        style: {},
        value: "",
        tagName: tag.toUpperCase(),
        className: "",
        innerHTML: "",
        textContent: "",
        getHTML: () => "",
      }),
    };

    return elements;
  }

  afterEach(() => {
    (globalThis as any).document = shimDocument;
  },);

  test("hides cards whose name and description miss the query", () => {
    const elements = stubDom("tav", [
      { name: "Tavern", desc: "cozy hall", },
      { name: "Forest", desc: "dark woods", },
    ],);

    ctx().filterLocations();
    expect(elements[0]!.style.display,).toBe("",);
    expect(elements[1]!.style.display,).toBe("none",);
  });

  test("matches case-insensitively and falls back to locationSearch", () => {
    const elements = stubDom(null, [
      { name: "Tavern", desc: "cozy hall", },
      { name: "Forest", desc: "dark woods", },
    ],);

    ctx({ locationSearch: "TAVERN", },).filterLocations();
    expect(elements[0]!.style.display,).toBe("",);
    expect(elements[1]!.style.display,).toBe("none",);
  });

  test("matches descriptions and shows all on empty query", () => {
    const descMatch = stubDom("cozy", [
      { name: "Tavern", desc: "cozy hall", },
      { name: "Forest", desc: "dark woods", },
    ],);

    ctx().filterLocations();
    expect(descMatch[0]!.style.display,).toBe("",);
    expect(descMatch[1]!.style.display,).toBe("none",);

    const empty = stubDom("", [
      { name: "Tavern", desc: "cozy hall", },
      { name: "Forest", desc: "dark woods", },
    ],);

    ctx().filterLocations();
    expect(empty[0]!.style.display,).toBe("",);
    expect(empty[1]!.style.display,).toBe("",);
  });

  test("hides everything without crashing when nothing matches", () => {
    const elements = stubDom("zzz", [{ name: "Tavern", desc: "cozy hall", },],);
    ctx().filterLocations();
    expect(elements[0]!.style.display,).toBe("none",);
  });

  test("re-applies the filter on the next tick after loading", async () => {
    mockFetch(200, { data: [], },);
    stubDom("", [],);
    let ticked = false;
    const c = ctx({
      $nextTick: (fn: () => void,) => {
        ticked = true;
        fn();
      },
    } as Partial<WorldEditState>,);

    await c.loadLocations();
    expect(ticked,).toBe(true,);
    expect(c.locationsLoaded,).toBe(true,);
  });
});

describe("worldLocations selection", () => {
  const rows = [
    { id: "l1", name: "A", description: null, parent_location_id: null, connections: [], },
    { id: "l2", name: "B", description: null, parent_location_id: null, connections: [], },
    { id: "l3", name: "C", description: null, parent_location_id: null, connections: [], },
  ];

  test("toggleLocationSelection supports plain and shift-range selection", () => {
    const c = ctx({ locations: rows as WorldEditState["locations"], },);
    c.toggleLocationSelection("l1",);
    expect(c.selectedLocationIds,).toEqual(["l1",],);
    expect(c.selectionAnchor,).toBe("l1",);
    c.toggleLocationSelection("l3", true,);
    expect(c.selectedLocationIds,).toEqual(["l1", "l2", "l3",],);
    c.toggleLocationSelection("l2",);
    expect(c.selectedLocationIds,).toEqual(["l1", "l3",],);
  });

  test("selectAllLocations and clearLocationSelection reset the anchor", () => {
    const c = ctx({ locations: rows as WorldEditState["locations"], },);
    c.selectAllLocations();
    expect(c.selectedLocationIds,).toEqual(["l1", "l2", "l3",],);
    c.clearLocationSelection();
    expect(c.selectedLocationIds,).toEqual([],);
    expect(c.selectionAnchor,).toBeNull();
  });
});

describe("worldLocations bulk actions", () => {
  const rows = [
    { id: "l1", name: "A", description: null, parent_location_id: null, connections: [], },
    { id: "l2", name: "B", description: null, parent_location_id: null, connections: [], },
  ];

  test("bulkDeleteLocations requires a second confirm before POSTing", async () => {
    const c = ctx({ locations: rows as WorldEditState["locations"], selectedLocationIds: ["l1", "l2",], },);
    await c.bulkDeleteLocations();
    expect(c.confirmBulkDeleteLocations,).toBe(true,);
    expect(fetchCalls,).toHaveLength(0,);

    mockFetch(200, { ok: true, succeeded: ["l1", "l2",], failed: [], data: [], },);
    await c.bulkDeleteLocations();
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/locations/batch/delete",);
    expect(JSON.parse(String(fetchCalls[0]!.opts?.body,),),).toEqual({ ids: ["l1", "l2",], },);
    expect(toasts,).toEqual([{ type: "success", message: "Locations deleted", },],);
    expect(c.selectedLocationIds,).toEqual([],);
    expect(c.confirmBulkDeleteLocations,).toBe(false,);
    expect(c.bulkDeleting,).toBe(false,);
  });

  test("bulkDeleteLocations keeps failed ids selected on partial failure", async () => {
    mockFetch(200, { ok: false, succeeded: ["l1",], failed: [{ id: "l2", reason: "not found", },], data: [], },);
    const c = ctx({ locations: rows as WorldEditState["locations"], selectedLocationIds: ["l1", "l2",], },);
    await c.bulkDeleteLocations();
    await c.bulkDeleteLocations();
    expect(toasts,).toEqual([
      { type: "error", message: "Some locations could not be updated", },
    ],);

    expect(c.selectedLocationIds,).toEqual(["l2",],);
    expect(fetchCalls.at(-1,)!.url,).toBe("/api/v1/worlds/w1/locations",);
  });

  test("bulkDeleteLocations toasts on a non-ok response or network failure", async () => {
    mockFetch(403, { error: "Forbidden", },);
    const c = ctx({ selectedLocationIds: ["l1",], },);
    await c.bulkDeleteLocations();
    await c.bulkDeleteLocations();
    expect(toasts,).toEqual([{ type: "error", message: "Forbidden", },],);

    toasts.length = 0;
    fetchHandler = () => {
      throw new Error("offline",);
    };

    await c.bulkDeleteLocations();
    await c.bulkDeleteLocations();
    expect(toasts,).toEqual([{ type: "error", message: "Network error", },],);
  });

  test("bulkReparentLocations POSTs targetParentId and clears selection on success", async () => {
    mockFetch(200, { ok: true, succeeded: ["l1", "l2",], failed: [], data: [], },);
    const c = ctx({
      locations: rows as WorldEditState["locations"],
      selectedLocationIds: ["l1", "l2",],
      reparentTargetId: "l3",
    },);

    await c.bulkReparentLocations();
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/locations/batch/reparent",);
    expect(JSON.parse(String(fetchCalls[0]!.opts?.body,),),).toEqual({
      ids: ["l1", "l2",],
      targetParentId: "l3",
    },);

    expect(toasts,).toEqual([{ type: "success", message: "Locations reparented", },],);
    expect(c.selectedLocationIds,).toEqual([],);
    expect(c.bulkReparenting,).toBe(false,);
  });

  test("bulkReparentLocations passes null for root and keeps failed ids selected", async () => {
    mockFetch(200, { ok: false, succeeded: ["l1",], failed: [{ id: "l2", reason: "move failed", },], data: [], },);
    const c = ctx({ selectedLocationIds: ["l1", "l2",], reparentTargetId: "", },);
    await c.bulkReparentLocations();
    expect(JSON.parse(String(fetchCalls[0]!.opts?.body,),),).toEqual({
      ids: ["l1", "l2",],
      targetParentId: null,
    },);

    expect(toasts,).toEqual([
      { type: "error", message: "Some locations could not be updated", },
    ],);

    expect(c.selectedLocationIds,).toEqual(["l2",],);
  });

  test("bulk actions no-op with an empty selection", async () => {
    const c = ctx();
    await c.bulkDeleteLocations();
    await c.bulkReparentLocations();
    expect(fetchCalls,).toHaveLength(0,);
  });

  test("world switch during an in-flight bulk action leaves the new world untouched", async () => {
    let resolveFetch!: (res: Response,) => void;
    fetchHandler = () =>
      new Promise<Response>((res,) => {
        resolveFetch = res;
      },);

    const c = ctx({ selectedLocationIds: ["l1",], },);
    await c.bulkDeleteLocations();
    const pending = c.bulkDeleteLocations();
    c.worldId = "w2";
    c.selectedLocationIds = ["w2-loc",];
    resolveFetch(Response.json({ succeeded: ["l1",], failed: [], },),);
    await pending;

    expect(c.selectedLocationIds,).toEqual(["w2-loc",],);
    expect(toasts,).toEqual([],);
  });
});
