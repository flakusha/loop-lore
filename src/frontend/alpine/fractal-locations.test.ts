// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { buildFractalState, } from "./fractal-locations";
import type { FractalState, } from "./fractal-locations";
import { formatTransportBadge, renderTreeMarkup, } from "./fractal-tree-render";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;

const globalState = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = globalState.apiFetch;
const originalBareFetch = (globalThis as { fetch?: unknown }).fetch;

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({ data: [], },);

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({ data: [], },);
  globalState.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  (globalThis as any).fetch = (url: any, opts: any,) => {
    calls.push({ url: String(url,), opts, },);
    return handler(String(url,), opts,);
  };
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  (globalThis as { fetch?: unknown }).fetch = originalBareFetch;
},);

describe("selectRoute staleness", () => {
  test("older selectRoute resolving first does not clobber the newer detail", async () => {
    const s = buildFractalState("w1",);
    const gates: Array<() => void> = [];
    const gated = (name: string,) =>
      new Promise<Response>((resolve,) => {
        gates.push(() =>
          resolve(
            Response.json({
              data: { id: "r1", name, kind: "sea", loop: false, seconds_per_unit: 60, stops: [], },
            },),
          )
        );
      },);

    let detailCalls = 0;
    handler = async (url,) => {
      if (url.includes("/travel-routes/r1",)) {
        detailCalls++;
        // First request resolves late (stale); second carries the newer detail.
        if (detailCalls <= 2) { return gated(detailCalls === 1 ? "Old" : "New",); }
        return Response.json({ data: null, },);
      }

      return Response.json({ data: [], },);
    };

    const first = s.selectRoute("r1",);
    const second = s.selectRoute("r1",);
    // Release only the stale response while the newer one is pending.
    gates[0]!();
    await first;
    expect(s.routeDetail,).toBeNull();

    gates[1]?.();
    await second;
    expect(s.routeDetail?.name,).toBe("New",);
  });
});

describe("buildFractalState factory", () => {
  test("initializes fields from worldId", () => {
    const s = buildFractalState("w1",);
    expect(s.worldId,).toBe("w1",);
    expect(s.tree,).toEqual([],);
    expect(s.routes,).toEqual([],);
    expect(s.loadingTree,).toBe(false,);
    expect(s.loadingRoutes,).toBe(false,);
    expect(s.loadedTree,).toBe(false,);
    expect(s.loadedRoutes,).toBe(false,);
    expect(s.error,).toBe(false,);
    expect(s.newRoute,).toEqual({ name: "", kind: "sea", loop: false, secondsPerUnit: 60, },);
    expect(s.selectedRouteId,).toBe("",);
    expect(s.routeDetail,).toBeNull();
    expect(s.flatLocations,).toEqual([],);
  });
});

describe("flatLocations getter", () => {
  test("flattens tree with indentation and depth", () => {
    const s = buildFractalState("w1",);
    s.tree = [
      {
        id: "a",
        name: "Root",
        parent_location_id: null,
        children: [
          { id: "b", name: "Child", parent_location_id: "a", children: [], },
          {
            id: "c",
            name: "Child2",
            parent_location_id: "a",
            children: [
              { id: "d", name: "Grand", parent_location_id: "c", children: [], },
            ],
          },
        ],
      },
    ] as unknown as FractalState["tree"];

    expect(s.flatLocations,).toEqual([
      { id: "a", label: "Root", depth: 0, },
      { id: "b", label: "— Child", depth: 1, },
      { id: "c", label: "— Child2", depth: 1, },
      { id: "d", label: "— — Grand", depth: 2, },
    ],);
  });
});

describe("loadRoutes auto-select", () => {
  test("auto-selects routes[0] when none selected", async () => {
    handler = async (url,) => {
      if (url.includes("/travel-routes/r1",)) {
        return Response.json({
          data: { id: "r1", name: "R", kind: "sea", loop: false, seconds_per_unit: 60, stops: [], },
        },);
      }

      return Response.json({ data: [{ id: "r1", name: "R", kind: "sea", loop: 0, seconds_per_unit: 60, },], },);
    };

    const s = buildFractalState("w1",);
    await s.loadRoutes();
    expect(s.routes.length,).toBe(1,);
    expect(s.loadedRoutes,).toBe(true,);
    expect(s.selectedRouteId,).toBe("r1",);
    expect(s.routeDetail,).not.toBeNull();
  });

  test("does not overwrite existing selectedRouteId", async () => {
    handler = async () =>
      Response.json({ data: [{ id: "r1", name: "R", kind: "sea", loop: 0, seconds_per_unit: 60, },], },);

    const s = buildFractalState("w1",);
    s.selectedRouteId = "existing";
    await s.loadRoutes();
    expect(s.selectedRouteId,).toBe("existing",);
  });
});

describe("createRoute", () => {
  test("trims name and resets draft on success", async () => {
    const s = buildFractalState("w1",);
    s.newRoute = { name: "  New Route  ", kind: "air", loop: true, secondsPerUnit: 30, };
    handler = async (_url, opts,) => {
      if (opts?.method === "POST") { return new Response(null, { status: 201, },); }
      return Response.json({ data: [], },);
    };

    await s.createRoute();
    expect(s.newRoute,).toEqual({ name: "", kind: "sea", loop: false, secondsPerUnit: 60, },);
    const post = calls.find((c,) => c.opts?.method === "POST");
    expect(post,).toBeTruthy();
    const body = JSON.parse(post!.opts!.body as string,);
    expect(body.name,).toBe("New Route",);
  });

  test("does nothing when name empty after trim", async () => {
    const s = buildFractalState("w1",);
    s.newRoute = { name: "   ", kind: "sea", loop: false, secondsPerUnit: 60, };
    await s.createRoute();
    expect(calls.length,).toBe(0,);
  });
});

type TreeRow = FractalState["tree"][number];

const mk = (
  id: string,
  depth: number,
  kind = "region",
  currentRouteId: string | null = null,
  travelProgress = 0,
  children: TreeRow[] = [],
): TreeRow => ({
  id,
  name: id,
  path: `/${id}/`,
  depth,
  kind,
  mobility_mode: kind === "transport" ? "free" : "static",
  current_route_id: currentRouteId,
  travel_progress: travelProgress,
  children,
});

describe("renderTreeMarkup", () => {
  test("renders every level of a 4-level chain", () => {
    const deep = mk("d", 3, "room", null, 0, [],);
    deep.name = "Deep & Co";
    const tree = [
      mk("a", 0, "region", null, 0, [
        mk("b", 1, "settlement", null, 0, [mk("c", 2, "building", null, 0, [deep,],),],),
      ],),
    ];

    const html = renderTreeMarkup(tree, {},);
    expect(html.match(/data-testid="fractal-tree-node"/g,)?.length,).toBe(4,);
    for (const depth of [0, 1, 2, 3,]) {
      expect(html,).toContain(`data-depth="${depth}"`,);
    }

    expect(html,).toContain("Deep &amp; Co",);
  });

  test("transport badge formats route name, progress % and ETA", () => {
    const ship = mk("ship", 1, "transport", "r1", 2,);
    const meta = { r1: ["Sea Lane", 5, 30,] as const, };
    expect(formatTransportBadge(ship, meta.r1,),).toBe("Sea Lane · 50% · ETA 1m",);
    const html = renderTreeMarkup([ship,], meta,);
    expect(html,).toContain('data-testid="fractal-transport-badge"',);
    expect(html,).toContain("Sea Lane · 50% · ETA 1m",);
  });

  test("static nodes render no transport badge", () => {
    const html = renderTreeMarkup([mk("home", 0,),], {},);
    expect(html,).toContain("home",);
    expect(html,).not.toContain("fractal-transport-badge",);
  });

  test("kind filter keeps matches and their ancestors", () => {
    const ship = mk("ship", 2, "transport",);
    const tree = [mk("a", 0, "region", null, 0, [mk("b", 1, "building", null, 0, [ship,],),],),];
    const html = renderTreeMarkup(tree, {}, "Transport",);
    expect(html.match(/data-testid="fractal-tree-node"/g,)?.length,).toBe(3,);
    expect(renderTreeMarkup(tree, {}, "Pocket",),).not.toContain("fractal-tree-node",);
  });
});

describe("fractal panel wiring", () => {
  test("mounts the recursive renderer and kind filter chips", () => {
    const html = readFileSync(
      join(import.meta.dir, "..", "..", "components", "world-edit", "fractal-panel.html",),
      "utf8",
    );

    expect(html,).toContain('x-html="fractalTreeMarkup(tree, routeMeta, filterKind)"',);
    expect(html,).toContain('x-for="kind in fractalKindOptions"',);
    expect(html,).not.toContain('<template x-for="node in tree"',);
  });
});

describe("loadTree and init", () => {
  test("loadTree stores the location tree and marks it loaded", async () => {
    handler = async () =>
      Response.json({ data: [{ id: "a", name: "Root", parent_location_id: null, children: [], },], },);

    const s = buildFractalState("w1",);

    await s.loadTree();

    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/locations/tree",);
    expect(s.tree.map((node,) => node.id),).toEqual(["a",],);
    expect(s.flatLocations.map((row,) => row.label),).toEqual(["Root",],);
    expect(s.loadedTree,).toBe(true,);
    expect(s.error,).toBe(false,);
    expect(s.loadingTree,).toBe(false,);
  });

  test("loadTree flags an error and keeps the previous tree when the fetch fails", async () => {
    handler = async () => new Response("nope", { status: 500, },);
    const s = buildFractalState("w1",);
    s.loadedTree = true;

    await s.loadTree();

    expect(s.error,).toBe(true,);
    expect(s.loadedTree,).toBe(true,);
    expect(s.loadingTree,).toBe(false,);
  });

  test("init loads both the tree and the routes on mount", () => {
    const s = buildFractalState("w1",);
    const loaded: string[] = [];
    s.loadTree = async () => {
      loaded.push("tree",);
    };

    s.loadRoutes = async () => {
      loaded.push("routes",);
    };

    s.init();

    expect(loaded,).toEqual(["tree", "routes",],);
  });
});

describe("loadRouteMeta cache", () => {
  test("reuses cached route metadata without refetching it", async () => {
    const s = buildFractalState("w1",);
    s.routes = [{ id: "r1", name: "R", kind: "sea", loop: 0, seconds_per_unit: 60, },];
    s.routeMeta = { r1: ["R", 3, 60,], };

    await s.loadRouteMeta();

    expect(calls.length,).toBe(0,);
    expect(s.routeMeta.r1,).toEqual(["R", 3, 60,],);
  });
});

describe("selectRoute failure paths", () => {
  test("keeps the detail empty when the response is not ok or not JSON", async () => {
    const s = buildFractalState("w1",);

    handler = async () => new Response("nope", { status: 500, },);
    await s.selectRoute("r1",);
    expect(s.selectedRouteId,).toBe("r1",);
    expect(s.routeDetail,).toBeNull();

    handler = async () => new Response("not json", { status: 200, },);
    await s.selectRoute("r1",);
    expect(s.routeDetail,).toBeNull();
  });
});

describe("attachTransport and detachTransport", () => {
  const ATTACH_URL = "/api/v1/worlds/w1/travel-routes/r1/attach/loc-1";
  const ROUTES_URL = "/api/v1/worlds/w1/travel-routes";

  test("attachTransport does nothing until both a location and a route are chosen", async () => {
    const s = buildFractalState("w1",);
    s.attachRouteId = "r1";

    await s.attachTransport();

    expect(calls.length,).toBe(0,);
  });

  test("attachTransport posts the attachment, clears the location and reloads the routes", async () => {
    handler = async (_url, opts,) =>
      opts?.method === "POST" ? new Response(null, { status: 204, },) : Response.json({ data: [], },);

    const s = buildFractalState("w1",);
    s.attachLocationId = "loc-1";
    s.attachRouteId = "r1";

    await s.attachTransport();

    expect(calls[0]?.url,).toBe(ATTACH_URL,);
    expect(calls[0]?.opts?.method,).toBe("POST",);
    expect(s.attachLocationId,).toBe("",);
    expect(s.attaching,).toBe(false,);
    expect(calls.at(-1,)?.url,).toBe(ROUTES_URL,);
  });

  test("attachTransport keeps the pending location and clears the busy flag when the request fails", async () => {
    handler = async () => new Response("nope", { status: 409, },);
    const s = buildFractalState("w1",);
    s.attachLocationId = "loc-1";
    s.attachRouteId = "r1";

    // The request helper throws on a non-2xx response; the rejection is
    // expected here and the state left behind is what matters.
    await s.attachTransport().catch(() => undefined);

    expect(s.attachLocationId,).toBe("loc-1",);
    expect(s.attaching,).toBe(false,);
    expect(calls.length,).toBe(1,);
  });

  test("detachTransport deletes the attachment and reloads the routes only on success", async () => {
    const s = buildFractalState("w1",);

    handler = async (_url, opts,) =>
      opts?.method === "DELETE" ? new Response(null, { status: 204, },) : Response.json({ data: [], },);

    await s.detachTransport("loc-1", "r1",);

    expect(calls[0]?.url,).toBe(ATTACH_URL,);
    expect(calls[0]?.opts?.method,).toBe("DELETE",);
    expect(calls.at(-1,)?.url,).toBe(ROUTES_URL,);

    // A failed delete rejects (the request helper throws on non-2xx) and
    // must not trigger a routes reload.
    calls.length = 0;
    handler = async () => new Response("nope", { status: 500, },);
    await s.detachTransport("loc-1", "r1",).catch(() => undefined);

    expect(calls.length,).toBe(1,);
  });
});
