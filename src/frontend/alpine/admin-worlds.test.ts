// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { adminWorlds, } from "./admin-worlds";
import { createWorldLicense, } from "./world-license";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; showToast?: (...args: unknown[]) => void };
const originalFetch = g.apiFetch;
const originalToast = g.showToast;

const WORLD = {
  id: "w-1",
  name: "Eldoria",
  description: "A test world",
  owner_id: "u-1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  locationCount: 7,
};

interface AlpineRuntime {
  reactive: <T extends object,>(target: T,) => T;
  effect: (callback: () => void,) => void;
}

class FakeMutationObserver {
  observe(): void {}
  disconnect(): void {}
  takeRecords(): unknown[] {
    return [];
  }
}

const tick = (): Promise<void> => new Promise((resolve,) => setTimeout(resolve, 0,));

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.showToast = () => {};

  adminWorlds.worldDetail = null;
  adminWorlds.powerAudit = [];
  adminWorlds.powerAuditWorldId = "";
  adminWorlds.selectedWorldIds = [];
  adminWorlds.bulkDeletingWorlds = false;
  adminWorlds.confirmBulkDeleteWorlds = false;
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
},);

test("viewWorld loads a single world into worldDetail", async () => {
  handler = async () => Response.json(WORLD,);

  await adminWorlds.viewWorld("w-1",);

  expect(calls[0]?.url,).toBe("/api/v1/admin/worlds/w-1",);
  expect(adminWorlds.worldDetail,).toEqual(WORLD,);
  expect(adminWorlds.loadingWorldDetail,).toBe(false,);
});

test("viewWorld clears the open detail and keeps it null on a 404", async () => {
  adminWorlds.worldDetail = WORLD;
  handler = async () => Response.json({ message: "World not found", }, { status: 404, },);

  await adminWorlds.viewWorld("missing",);

  expect(adminWorlds.worldDetail,).toBeNull();
});

test("closeWorldDetail resets the detail and audit state", () => {
  adminWorlds.worldDetail = WORLD;
  adminWorlds.powerAudit = [{ worldItemId: "x", } as never,];
  adminWorlds.powerAuditWorldId = "w-1";

  adminWorlds.closeWorldDetail();

  expect(adminWorlds.worldDetail,).toBeNull();
  expect(adminWorlds.powerAudit,).toEqual([],);
  expect(adminWorlds.powerAuditWorldId,).toBe("",);
});

test("loadPowerAudit stores the ranked rows for the requested world", async () => {
  const items = [
    {
      worldItemId: "wi-1",
      itemId: "i-1",
      name: "Sword",
      category: "weapon",
      rarity: "rare",
      maxStatDelta: 10,
      drift: 0,
      maxDurability: 20,
      score: 30,
    },
  ];

  handler = async (url,) =>
    url === "/api/v1/admin/worlds/w-1/items/power-audit"
      ? Response.json({ worldId: "w-1", limit: 20, items, },)
      : Response.json({},);

  await adminWorlds.loadPowerAudit("w-1",);

  expect(calls[0]?.url,).toBe("/api/v1/admin/worlds/w-1/items/power-audit",);
  expect(adminWorlds.powerAudit,).toEqual(items,);
  expect(adminWorlds.powerAuditWorldId,).toBe("w-1",);
  expect(adminWorlds.loadingPowerAudit,).toBe(false,);
});

test("loadPowerAudit tolerates a non-array items payload", async () => {
  handler = async () => Response.json({ worldId: "w-1", items: null, },);

  await adminWorlds.loadPowerAudit("w-1",);

  expect(adminWorlds.powerAudit,).toEqual([],);
});

test("viewWorld discards an earlier response after a newer world is selected", async () => {
  let resolveSlow: (value: Response,) => void = () => {};
  handler = (url,) => {
    if (url === "/api/v1/admin/worlds/w-slow") {
      return new Promise<Response>((resolve,) => {
        resolveSlow = resolve;
      },);
    }

    return Promise.resolve(Response.json({ ...WORLD, id: "w-2", name: "Other", },),);
  };

  const slow = adminWorlds.viewWorld("w-slow",);
  await adminWorlds.viewWorld("w-2",);
  resolveSlow(Response.json({ ...WORLD, id: "w-slow", name: "Slow", },),);
  await slow;

  expect(adminWorlds.worldDetail?.id,).toBe("w-2",);
  expect(adminWorlds.loadingWorldDetail,).toBe(false,);
});

test("switching worlds while detail is open reinitializes the license panel for the new world", async () => {
  handler = async (url,) => {
    if (url === "/api/v1/admin/worlds/w-1") { return Response.json(WORLD,); }
    if (url === "/api/v1/admin/worlds/w-2") {
      return Response.json({ ...WORLD, id: "w-2", name: "Other", },);
    }

    if (url.endsWith("/license/use-flags",)) { return Response.json({ data: [], },); }
    return new Response(null, { status: 404, },);
  };

  const globals = globalThis as unknown as Record<string, unknown>;
  const originalWindow = globals.window;
  const originalMutationObserver = globals.MutationObserver;
  globals.MutationObserver = FakeMutationObserver;
  globals.window = {
    Element: { prototype: {}, },
    MutationObserver: FakeMutationObserver,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  try {
    const { default: Alpine, } = await import("alpinejs");
    const runtime = Alpine as unknown as AlpineRuntime;
    const scope = runtime.reactive(adminWorlds,);
    const panel: { current: { worldId: string; license: ReturnType<typeof createWorldLicense> } | null } = {
      current: null,
    };

    // Mirrors Alpine's x-if + inner x-data: the binding evaluates once per mount.
    runtime.effect(() => {
      const detail = scope.worldDetail;
      if (!detail) {
        panel.current = null;
        return;
      }

      if (!panel.current) {
        const worldId = detail.id;
        panel.current = { worldId, license: createWorldLicense(worldId,), };
      }
    },);

    await tick();

    await scope.viewWorld("w-1",);
    await tick();
    expect(panel.current?.worldId,).toBe("w-1",);

    await scope.viewWorld("w-2",);
    await tick();
    expect(panel.current?.worldId,).toBe("w-2",);

    const licenseCallsStart = calls.length;
    await panel.current!.license.init();
    expect(calls.slice(licenseCallsStart,).map((c,) => c.url).sort(),).toEqual([
      "/api/v1/worlds/w-2/license",
      "/api/v1/worlds/w-2/license/use-flags",
    ],);
  } finally {
    globals.window = originalWindow;
    globals.MutationObserver = originalMutationObserver;
  }
});

function freshWorldsHost() {
  let overviewCalls = 0;
  const host = {
    ...adminWorlds,
    pageSize: 50,
    loadOverview: async () => {
      overviewCalls += 1;
    },
  };

  return { host, overviewCalls: () => overviewCalls, };
}

function captureToasts(): [string, string,][] {
  const toasts: [string, string,][] = [];
  g.showToast = (...args: unknown[]) => {
    toasts.push([String(args[0],), String(args[1] ?? "",),],);
  };

  return toasts;
}

const LIST_BODY = { data: [WORLD,], total: 51, page: 1, pageSize: 50, };

test("loadWorlds stores the page and encodes the search query", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const { host, } = freshWorldsHost();
  host.worldPage = 2;
  host.worldSearch = "a b";

  await host.loadWorlds();

  expect(calls[0]?.url,).toBe("/api/v1/admin/worlds?page=2&pageSize=50&q=a%20b",);
  expect(host.worlds.length,).toBe(1,);
  expect(host.worlds[0]?.id,).toBe("w-1",);
  expect(host.worldTotal,).toBe(51,);
  expect(host.loadingWorlds,).toBe(false,);
});

test("loadWorlds drops a stale response that resolves after a newer search", async () => {
  const gates: ((res: Response,) => void)[] = [];
  handler = () => {
    const { promise, resolve, } = Promise.withResolvers<Response>();
    gates.push(resolve,);
    return promise;
  };

  const { host, } = freshWorldsHost();

  const first = host.loadWorlds();
  host.worldSearch = "newer";
  const second = host.loadWorlds();

  gates[1]?.(Response.json({ data: [{ ...WORLD, id: "w-2", },], total: 2, page: 1, pageSize: 50, },),);
  await second;
  expect(host.worlds[0]?.id,).toBe("w-2",);
  expect(host.worldTotal,).toBe(2,);

  // The older request resolves last — its rows must be dropped.
  gates[0]?.(Response.json(LIST_BODY,),);
  await first;

  expect(host.worlds[0]?.id,).toBe("w-2",);
  expect(host.worldTotal,).toBe(2,);
  expect(host.loadingWorlds,).toBe(false,);
});

test("loadWorlds swallows a network failure and clears loading", async () => {
  handler = async () => {
    throw new Error("offline",);
  };

  const { host, } = freshWorldsHost();

  await host.loadWorlds();

  expect(host.worlds,).toEqual([],);
  expect(host.loadingWorlds,).toBe(false,);
  expect(host.worldsError,).toBe("Failed to load",);
});

test("loadWorlds sets worldsError on non-ok and clears it on retry", async () => {
  handler = async () => Response.json({ error: "nope", }, { status: 500, },);
  const { host, } = freshWorldsHost();

  await host.loadWorlds();
  expect(host.worldsError,).toBe("Failed to load",);
  expect(host.loadingWorlds,).toBe(false,);

  handler = async () => Response.json(LIST_BODY,);
  await host.loadWorlds();
  expect(host.worldsError,).toBe("",);
  expect(host.worlds.length,).toBe(1,);
});

test("worldPages derives from total and pageSize with a floor of 1", () => {
  (adminWorlds as unknown as { pageSize: number }).pageSize = 50;
  adminWorlds.worldTotal = 51;
  expect(adminWorlds.worldPages,).toBe(2,);
  adminWorlds.worldTotal = 0;
  expect(adminWorlds.worldPages,).toBe(1,);
});

test("goWorldsPage, searchWorlds and clearWorldFilters reload with reset page", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const { host, } = freshWorldsHost();
  host.worldSearch = "eld";

  await host.goWorldsPage(3,);
  expect(host.worldPage,).toBe(3,);
  expect(calls.at(-1,)?.url,).toContain("page=3",);

  host.searchWorlds();
  await tick();
  expect(host.worldPage,).toBe(1,);
  expect(calls.at(-1,)?.url,).toContain("q=eld",);

  host.clearWorldFilters();
  await tick();
  expect(host.worldSearch,).toBe("",);
  expect(host.worldPage,).toBe(1,);
  expect(calls.at(-1,)?.url,).not.toContain("q=",);
});

test("deleteWorld no-ops until the delete is confirmed", async () => {
  const { host, } = freshWorldsHost();
  host.confirmDeleteWorld = "other";
  await host.deleteWorld("w-1",);
  expect(calls,).toEqual([],);
});

test("deleteWorld reloads the list and overview on success", async () => {
  const toasts = captureToasts();
  handler = async (_url, opts,) => opts?.method === "DELETE" ? Response.json({},) : Response.json(LIST_BODY,);
  const { host, overviewCalls, } = freshWorldsHost();
  host.confirmDeleteWorld = "w-1";

  await host.deleteWorld("w-1",);

  expect(calls[0]?.url,).toBe("/api/v1/admin/worlds/w-1",);
  expect(calls[0]?.opts?.method,).toBe("DELETE",);
  expect(host.confirmDeleteWorld,).toBe("",);
  expect(host.worlds.length,).toBe(1,);
  expect(overviewCalls(),).toBe(1,);
  expect(toasts[0]?.[0],).toBe("success",);
});

test("deleteWorld surfaces the server error and does not reload", async () => {
  const toasts = captureToasts();
  handler = async () => Response.json({ error: "World has chats", }, { status: 409, },);
  const { host, overviewCalls, } = freshWorldsHost();
  host.confirmDeleteWorld = "w-1";

  await host.deleteWorld("w-1",);

  expect(calls.length,).toBe(1,);
  expect(toasts,).toEqual([["error", "World has chats",],],);
  expect(overviewCalls(),).toBe(0,);
});

test("deleteWorld toasts a network error on throw or malformed error body", async () => {
  const toasts = captureToasts();
  const { host, } = freshWorldsHost();
  host.confirmDeleteWorld = "w-1";

  handler = async () => new Response("nope", { status: 500, },);
  await host.deleteWorld("w-1",);
  expect(toasts.at(-1,)?.[0],).toBe("error",);

  handler = async () => {
    throw new Error("offline",);
  };

  await host.deleteWorld("w-1",);
  expect(toasts.at(-1,)?.[0],).toBe("error",);
  expect(toasts.at(-1,)?.[1].length,).toBeGreaterThan(0,);
});

test("viewWorld toasts a network error when the current request fails", async () => {
  const toasts = captureToasts();
  handler = async () => {
    throw new Error("offline",);
  };

  await adminWorlds.viewWorld("w-1",);

  expect(adminWorlds.worldDetail,).toBeNull();
  expect(adminWorlds.loadingWorldDetail,).toBe(false,);
  expect(toasts.length,).toBe(1,);
  expect(toasts[0]?.[0],).toBe("error",);
});

test("viewWorld stays silent when a superseded request fails late", async () => {
  const toasts = captureToasts();
  const rejecters: ((err: Error,) => void)[] = [];
  handler = (url,) =>
    url.endsWith("/w-1",)
      ? new Promise<Response>((_resolve, reject,) => {
        rejecters.push(reject,);
      },)
      : Promise.resolve(Response.json({ ...WORLD, id: "w-2", name: "Second", },),);

  const first = adminWorlds.viewWorld("w-1",);
  await adminWorlds.viewWorld("w-2",);
  rejecters[0]?.(new Error("late failure",),);
  await first;

  expect(toasts,).toEqual([],);
  expect(adminWorlds.worldDetail?.id,).toBe("w-2",);
  expect(adminWorlds.loadingWorldDetail,).toBe(false,);
});

test("loadPowerAudit surfaces server and network errors", async () => {
  const toasts = captureToasts();

  handler = async () => Response.json({ error: "Audit unavailable", }, { status: 503, },);
  await adminWorlds.loadPowerAudit("w-1",);
  expect(toasts,).toEqual([["error", "Audit unavailable",],],);
  expect(adminWorlds.loadingPowerAudit,).toBe(false,);

  handler = async () => {
    throw new Error("offline",);
  };

  await adminWorlds.loadPowerAudit("w-1",);
  expect(toasts.at(-1,)?.[0],).toBe("error",);
  expect(toasts.at(-1,)?.[1].length,).toBeGreaterThan(0,);
  expect(adminWorlds.loadingPowerAudit,).toBe(false,);
});

test("toggleWorldSelection, selectAllWorlds and clearWorldSelection manage selection", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const { host, } = freshWorldsHost();
  host.selectedWorldIds = [];
  await host.loadWorlds();

  host.toggleWorldSelection("w-1",);
  expect(host.selectedWorldIds,).toEqual(["w-1",],);
  host.selectAllWorlds();
  expect(host.selectedWorldIds,).toEqual(["w-1",],);
  host.clearWorldSelection();
  expect(host.selectedWorldIds,).toEqual([],);
});

test("bulkDeleteWorlds arms on first click and deletes on the second", async () => {
  const toasts = captureToasts();
  handler = async (_url, opts,) =>
    opts?.method === "POST"
      ? Response.json({ ok: true, succeeded: ["w-1", "w-2",], failed: [], },)
      : Response.json(LIST_BODY,);

  const { host, overviewCalls, } = freshWorldsHost();
  host.selectedWorldIds = ["w-1", "w-2",];

  await host.bulkDeleteWorlds();
  expect(host.confirmBulkDeleteWorlds,).toBe(true,);
  expect(calls,).toEqual([],);

  await host.bulkDeleteWorlds();
  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(post?.url,).toBe("/api/v1/admin/worlds/batch/delete",);
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({ ids: ["w-1", "w-2",], },);
  expect(host.selectedWorldIds,).toEqual([],);
  expect(host.confirmBulkDeleteWorlds,).toBe(false,);
  expect(toasts,).toEqual([["success", "World deleted",],],);
  expect(overviewCalls(),).toBe(1,);
  expect(calls.some((c,) => c.url.startsWith("/api/v1/admin/worlds?page=",)),).toBe(true,);
});

test("bulkDeleteWorlds disarms on selection change or clear without posting", async () => {
  const { host, } = freshWorldsHost();
  host.worlds = [WORLD, { ...WORLD, id: "w-2", },];
  host.selectedWorldIds = ["w-1",];

  await host.bulkDeleteWorlds();
  expect(host.confirmBulkDeleteWorlds,).toBe(true,);
  host.toggleWorldSelection("w-2",);
  expect(host.confirmBulkDeleteWorlds,).toBe(false,);

  await host.bulkDeleteWorlds();
  expect(host.confirmBulkDeleteWorlds,).toBe(true,);
  host.clearWorldSelection();
  expect(host.confirmBulkDeleteWorlds,).toBe(false,);
  expect(calls,).toEqual([],);
});

test("bulkDeleteWorlds keeps only failed ids on partial failure", async () => {
  const toasts = captureToasts();
  handler = async (_url, opts,) =>
    opts?.method === "POST"
      ? Response.json({ ok: false, succeeded: ["w-1",], failed: [{ id: "w-2", reason: "not found", },], },)
      : Response.json(LIST_BODY,);

  const { host, } = freshWorldsHost();
  host.selectedWorldIds = ["w-1", "w-2",];

  await host.bulkDeleteWorlds();
  await host.bulkDeleteWorlds();

  expect(host.selectedWorldIds,).toEqual(["w-2",],);
  expect(host.confirmBulkDeleteWorlds,).toBe(false,);
  expect(toasts,).toEqual([["error", "Failed",],],);
});

test("bulkDeleteWorlds toasts errors on non-ok and network failure", async () => {
  const toasts = captureToasts();
  const { host, overviewCalls, } = freshWorldsHost();
  host.selectedWorldIds = [];

  await host.bulkDeleteWorlds();
  expect(calls,).toEqual([],);
  expect(host.confirmBulkDeleteWorlds,).toBe(false,);

  host.selectedWorldIds = ["w-1",];
  handler = async () => Response.json({ error: "forbidden", }, { status: 403, },);
  await host.bulkDeleteWorlds();
  expect(calls,).toEqual([],);
  await host.bulkDeleteWorlds();
  expect(toasts,).toEqual([["error", "Failed",],],);
  expect(host.selectedWorldIds,).toEqual(["w-1",],);
  expect(overviewCalls(),).toBe(0,);

  handler = async () => {
    throw new Error("offline",);
  };

  await host.bulkDeleteWorlds();
  await host.bulkDeleteWorlds();
  expect(toasts.at(-1,),).toEqual(["error", "Network error",],);
  expect(host.bulkDeletingWorlds,).toBe(false,);
  expect(host.confirmBulkDeleteWorlds,).toBe(false,);
});
