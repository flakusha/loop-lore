// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the item review mixin: pending placement requests (approve/reject)
 * and pending item definitions (approve, reject via DELETE), plus template and
 * locale wiring.
 */

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { worldItemsReview, type WorldItemsReviewState, } from "./world-items-review";
import type { WorldEditState, } from "./world-types";

const fetchCalls: { url: string; opts?: RequestInit }[] = [];
let fetchHandler: ((url: string, opts?: RequestInit,) => Response | Promise<Response>) | null = null;
let toasts: { type: string; message: string }[] = [];
let confirmResult = true;

const originalApiFetch = (globalThis as Record<string, unknown>).apiFetch;
const originalShowToast = (globalThis as Record<string, unknown>).showToast;
const originalConfirm = globalThis.confirm;

interface ReviewCtx extends WorldEditState, WorldItemsReviewState {}

function ctx(overrides?: Partial<ReviewCtx>,): ReviewCtx {
  return {
    ...(worldItemsReview as unknown as WorldEditState),
    ...(worldItemsReview as unknown as WorldItemsReviewState),
    worldId: "w1",
    items: [{
      id: "item-1",
      name: "Iron Sword",
      description: null,
      category: "weapon",
      rarity: "common",
      value: 0,
      weight: 0,
      stackable: false,
      max_stack: 1,
      properties: null,
    },],
    ...overrides,
  } as ReviewCtx;
}

function mockRoutes(routes: Record<string, { status: number; body?: unknown }>,) {
  fetchHandler = (url: string,) => {
    const match = Object.keys(routes,).find((key,) => url.includes(key,));
    const { status, body = {}, } = match ? routes[match]! : { status: 404, };
    return Response.json(body, { status, },);
  };
}

beforeEach(() => {
  fetchCalls.length = 0;
  fetchHandler = null;
  toasts = [];
  confirmResult = true;
  (globalThis as Record<string, unknown>).apiFetch = async (url: string | URL, opts?: RequestInit,) => {
    fetchCalls.push({ url: String(url,), opts, },);
    if (!fetchHandler) { return new Response("{}", { status: 500, },); }
    return await fetchHandler(String(url,), opts ?? {},);
  };

  (globalThis as Record<string, unknown>).showToast = (...args: unknown[]) => {
    toasts.push({ type: String(args[0],), message: String(args[1],), },);
  };

  globalThis.confirm = () => confirmResult;
},);

afterEach(() => {
  fetchHandler = null;
  (globalThis as Record<string, unknown>).apiFetch = originalApiFetch;
  (globalThis as Record<string, unknown>).showToast = originalShowToast;
  globalThis.confirm = originalConfirm;
},);

const placementRow = {
  id: "pr-1",
  world_id: "w1",
  item_id: "item-1",
  kind: "location",
  location_id: "loc-1",
  actor_id: null,
  quantity: 2,
  hidden: 0,
  chat_id: "chat-1",
  requested_by_role: "assistant",
  status: "pending",
  created_at: "2027-01-01T00:00:00Z",
  resolved_at: null,
};

const definitionRow = {
  id: "def-1",
  name: "Rusty Key",
  description: "Opens the cellar",
  category: "key_item",
  rarity: "common",
  approved_at: null,
};

describe("worldItemsReview.loadItemReview", () => {
  test("loads pending placements and pending definitions", async () => {
    mockRoutes({
      "/item-placement-requests/pending": { status: 200, body: { data: [placementRow,], total: 1, }, },
      "/items/pending": { status: 200, body: { data: [definitionRow,], total: 1, }, },
    },);

    const c = ctx();
    await c.loadItemReview();

    expect(fetchCalls.map((f,) => f.url),).toEqual([
      "/api/v1/worlds/w1/item-placement-requests/pending",
      "/api/v1/worlds/w1/items/pending",
    ],);

    expect(c.pendingPlacements,).toHaveLength(1,);
    expect(c.pendingPlacements[0],).toMatchObject({
      id: "pr-1",
      item_id: "item-1",
      kind: "location",
      location_id: "loc-1",
      quantity: 2,
      requested_by_role: "assistant",
    },);

    expect(c.pendingDefinitions,).toHaveLength(1,);
    expect(c.pendingDefinitions[0],).toMatchObject({ id: "def-1", name: "Rusty Key", category: "key_item", },);
    expect(c.loadingPendingReview,).toBe(false,);
    expect(c.pendingReviewError,).toBe("",);
  });

  test("sets a visible error on a non-2xx response", async () => {
    mockRoutes({
      "/item-placement-requests/pending": { status: 404, },
      "/items/pending": { status: 404, },
    },);

    const c = ctx();
    await c.loadItemReview();
    expect(c.pendingReviewError,).toBeTruthy();
    expect(c.loadingPendingReview,).toBe(false,);
  });

  test("pendingItemName resolves known ids and falls back to the id", () => {
    const c = ctx();
    expect(c.pendingItemName("item-1",),).toBe("Iron Sword",);
    expect(c.pendingItemName("missing",),).toBe("missing",);
  });
});

describe("worldItemsReview placement actions", () => {
  test("approvePlacement POSTs to the approve route and refreshes", async () => {
    mockRoutes({
      "/approve": { status: 200, body: { ok: true, id: "pr-1", instance_id: "inst-1", }, },
      "/item-placement-requests/pending": { status: 200, body: { data: [], total: 0, }, },
      "/items/pending": { status: 200, body: { data: [], total: 0, }, },
    },);

    const c = ctx();
    await c.approvePlacement("pr-1",);

    expect(fetchCalls[0]?.url,).toBe("/api/v1/worlds/w1/item-placement-requests/pr-1/approve",);
    expect(fetchCalls[0]?.opts?.method,).toBe("POST",);
    expect(fetchCalls.some((f,) => f.url.endsWith("/item-placement-requests/pending",)),).toBe(true,);
    expect(toasts[0],).toMatchObject({ type: "success", },);
    expect(c.resolvingPlacementId,).toBe("",);
  });

  test("approvePlacement surfaces the server error on 409 and does not refresh", async () => {
    mockRoutes({
      "/approve": { status: 409, body: { error: "Placement request was already rejected", }, },
    },);

    const c = ctx();
    await c.approvePlacement("pr-1",);

    expect(toasts,).toEqual([{ type: "error", message: "Placement request was already rejected", },],);
    expect(fetchCalls,).toHaveLength(1,);
    expect(c.resolvingPlacementId,).toBe("",);
  });

  test("rejectPlacement POSTs to the reject route and refreshes", async () => {
    mockRoutes({
      "/reject": { status: 200, body: { ok: true, id: "pr-1", }, },
      "/item-placement-requests/pending": { status: 200, body: { data: [], total: 0, }, },
      "/items/pending": { status: 200, body: { data: [], total: 0, }, },
    },);

    const c = ctx();
    await c.rejectPlacement("pr-1",);

    expect(fetchCalls[0]?.url,).toBe("/api/v1/worlds/w1/item-placement-requests/pr-1/reject",);
    expect(fetchCalls[0]?.opts?.method,).toBe("POST",);
    expect(toasts[0],).toMatchObject({ type: "success", },);
  });
});

describe("worldItemsReview definition actions", () => {
  test("approveDefinition POSTs to the item approve route and refreshes", async () => {
    mockRoutes({
      "/items/def-1/approve": { status: 200, body: { ok: true, id: "def-1", }, },
      "/item-placement-requests/pending": { status: 200, body: { data: [], total: 0, }, },
      "/items/pending": { status: 200, body: { data: [], total: 0, }, },
    },);

    const c = ctx();
    await c.approveDefinition("def-1",);

    expect(fetchCalls[0]?.url,).toBe("/api/v1/worlds/w1/items/def-1/approve",);
    expect(fetchCalls[0]?.opts?.method,).toBe("POST",);
    expect(toasts[0],).toMatchObject({ type: "success", },);
  });

  test("rejectDefinition confirms then DELETEs the definition", async () => {
    mockRoutes({
      "/items/def-1": { status: 204, },
      "/items/pending": { status: 200, body: { data: [], total: 0, }, },
      "/item-placement-requests/pending": { status: 200, body: { data: [], total: 0, }, },
    },);

    const c = ctx();
    await c.rejectDefinition("def-1",);

    expect(fetchCalls[0]?.url,).toBe("/api/v1/worlds/w1/items/def-1",);
    expect(fetchCalls[0]?.opts?.method,).toBe("DELETE",);
    expect(toasts[0],).toMatchObject({ type: "success", },);
  });

  test("rejectDefinition cancels when the confirm dialog is dismissed", async () => {
    confirmResult = false;
    const c = ctx();
    await c.rejectDefinition("def-1",);
    expect(fetchCalls,).toHaveLength(0,);
  });
});

describe("review template and locale wiring", () => {
  const newKeys = [
    "pendingReview",
    "loadingPendingReview",
    "pendingPlacements",
    "pendingDefinitions",
    "noPendingPlacements",
    "noPendingDefinitions",
    "approvePlacement",
    "rejectPlacement",
    "approveDefinition",
    "rejectDefinition",
    "placementApproved",
    "placementRejected",
    "definitionApproved",
    "definitionRejected",
  ];

  test("items panel includes the review partial with approve/reject handlers", () => {
    const panel = readFileSync(join(import.meta.dir, "../../components/world-edit/items-panel.html",), "utf8",);
    expect(panel,).toContain("{{> world-edit/_items-review-panel.html }}",);

    const partial = readFileSync(
      join(import.meta.dir, "../../components/world-edit/_items-review-panel.html",),
      "utf8",
    );

    for (
      const handler of [
        "approvePlacement(p.id)",
        "rejectPlacement(p.id)",
        "approveDefinition(d.id)",
        "rejectDefinition(d.id)",
      ]
    ) {
      expect(partial,).toContain(handler,);
    }
  });

  test("every new i18n key exists in all locales", () => {
    const locales = ["en", "ar", "de", "es", "fr", "ja", "ko", "pt", "ru", "zh",];
    for (const locale of locales) {
      const json = JSON.parse(
        readFileSync(join(import.meta.dir, `../../public/locales/${locale}.json`,), "utf8",),
      ) as { worlds?: { items?: Record<string, unknown> } };

      for (const key of newKeys) {
        expect(json.worlds?.items?.[key], `${locale}.json worlds.items.${key}`,).toBeTruthy();
      }
    }
  });
});
