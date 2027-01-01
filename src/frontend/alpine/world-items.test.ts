import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { worldItems, } from "./world-items";
import { worldItemsBulk, } from "./world-items-bulk";
import type { WorldEditState, } from "./world-types";

// The mixin's methods rely on browser globals (apiFetch / showToast / confirm).
// `apiFetch` is used as a declared global (loaders.d.ts sets `var apiFetch`) which
// htmx.ts wires at runtime via `globalThis.apiFetch` — so stub that global directly
// (mock.module only intercepts module imports; world-items.ts has no import).
const fetchCalls: { url: string; opts?: RequestInit }[] = [];
let fetchHandler: ((url: string, opts?: RequestInit,) => Response | Promise<Response>) | null = null;
let toasts: { type: string; message: string }[] = [];

const originalApiFetch = (globalThis as Record<string, unknown>).apiFetch;
const originalShowToast = (globalThis as Record<string, unknown>).showToast;
const originalConfirm = globalThis.confirm;

/**
 * @param overrides
 */
type PreviewCtx = WorldEditState & {
  itemsError: string;
  showGenerateForm: boolean;
  genCategory: string;
  genRarity: string;
  genCount: number;
  genSeed: string;
  previewItems: {
    world_id: string;
    name: string;
    category: string;
    rarity: string;
    value: number;
    weight: number;
    name_conflict: boolean;
  }[];
  previewingItems: boolean;
  confirmingItems: boolean;
  previewBody: Record<string, unknown> | null;
  buildGenerateBody(): Record<string, unknown>;
  previewGenerate(): Promise<void>;
  confirmGenerateItems(): Promise<void>;
  selectedItemIds: string[];
  itemSelectionAnchor: string | null;
  confirmBulkDeleteItems: boolean;
  bulkDeletingItems: boolean;
  toggleItemSelection(itemId: string, shiftKey?: boolean,): void;
  selectAllItems(): void;
  clearItemSelection(): void;
  bulkDeleteItems(): Promise<void>;
};

function ctx(overrides?: Partial<PreviewCtx>,): PreviewCtx {
  return {
    ...worldItemsBulk,
    ...(worldItems as WorldEditState),
    worldId: "w1",
    ...overrides,
  } as PreviewCtx;
}

/**
 * @param status
 * @param body
 */
function mockFetch(status: number, body: unknown = {},) {
  fetchHandler = (_url: string, _opts?: RequestInit,) => Response.json(body, { status, },);
}

beforeEach(() => {
  fetchCalls.length = 0;
  fetchHandler = null;
  toasts = [];
  (globalThis as Record<string, unknown>).apiFetch = async (url: string | URL, opts?: RequestInit,) => {
    fetchCalls.push({ url: String(url,), opts, },);
    if (!fetchHandler) { return new Response("{}", { status: 500, },); }
    return await fetchHandler(String(url,), opts ?? {},);
  };

  (globalThis as Record<string, unknown>).showToast = (...args: unknown[]) => {
    toasts.push({ type: String(args[0],), message: String(args[1],), },);
  };

  globalThis.confirm = () => true;
},);

afterEach(() => {
  fetchHandler = null;
  (globalThis as Record<string, unknown>).apiFetch = originalApiFetch;
  (globalThis as Record<string, unknown>).showToast = originalShowToast;
  globalThis.confirm = originalConfirm;
},);

const sampleItems = {
  data: [
    {
      id: "item-1",
      name: "Iron Sword",
      description: "A sturdy blade",
      category: "weapon",
      rarity: "uncommon",
      value: 120,
      weight: 3,
      stackable: false,
      max_stack: 1,
      properties: null,
    },
  ],
};

describe("worldItems.loadItems", () => {
  test("maps data.data into item definitions", async () => {
    mockFetch(200, sampleItems,);
    const c = ctx();
    await c.loadItems();
    expect(c.items,).toHaveLength(1,);
    expect(c.items[0],).toMatchObject({
      id: "item-1",
      name: "Iron Sword",
      category: "weapon",
      rarity: "uncommon",
      value: 120,
      weight: 3,
    },);

    expect(c.itemsLoaded,).toBe(true,);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/items",);
  });

  test("sets itemsLoaded only on success", async () => {
    mockFetch(500, {},);
    const c = ctx();
    await c.loadItems();
    expect(c.items,).toHaveLength(0,);
    expect(c.itemsLoaded,).toBe(false,);
  });

  test("sets itemsError on a non-ok response and clears it on a later successful load", async () => {
    mockFetch(500, {},);
    const c = ctx();
    await c.loadItems();
    expect(c.itemsError,).toBe("errors.loadFailed",);
    expect(c.loadingItems,).toBe(false,);

    mockFetch(200, sampleItems,);
    await c.loadItems();
    expect(c.itemsError,).toBe("",);
    expect(c.itemsLoaded,).toBe(true,);
  });

  test("sets itemsError when apiFetch rejects", async () => {
    fetchHandler = () => Promise.reject(new Error("offline",),);
    const c = ctx();
    await c.loadItems();
    expect(c.itemsError,).toBe("errors.loadFailed",);
    expect(c.loadingItems,).toBe(false,);
  });
});

describe("worldItems stale loads", () => {
  test("older loadItems resolving first does not clobber the newer load's state", async () => {
    const gates: Array<() => void> = [];
    const gated = () =>
      new Promise<Response>((resolve,) => {
        gates.push(() => resolve(Response.json({ data: [sampleItems.data[0],], },),));
      },);

    let calls = 0;
    fetchHandler = () => {
      calls++;
      // Both requests resolve late; the first one is released while the
      // second (newer) is still in flight.
      if (calls <= 2) { return gated(); }
      return Response.json({ data: [], },);
    };

    const c = ctx();
    const first = c.loadItems();
    const second = c.loadItems();
    // Release only the stale request while the newer one is still in flight.
    gates[0]!();
    await first;

    // The stale request must not clear the newer load's loading flag…
    expect(c.loadingItems,).toBe(true,);
    // …and its payload must not overwrite state while the newer one runs.
    expect(c.items,).toEqual([],);

    gates[1]?.();
    await second;
    // The newer load wins: its payload lands once it resolves.
    expect(c.items,).toEqual([
      expect.objectContaining({ id: "item-1", name: "Iron Sword", },),
    ],);

    expect(c.itemsLoaded,).toBe(true,);
    expect(c.loadingItems,).toBe(false,);
  });

  test("a stale failure does not set itemsError while a newer load is in flight", async () => {
    const release: Array<() => void> = [];
    let calls = 0;
    fetchHandler = () => {
      calls++;
      if (calls === 1) {
        return new Promise<Response>((resolve,) => {
          release.push(() => resolve(new Response("{}", { status: 500, },),));
        },);
      }

      return new Promise<Response>((resolve,) => {
        release.push(() => resolve(Response.json(sampleItems,),));
      },);
    };

    const c = ctx({ itemsError: "errors.loadFailed", },);
    const first = c.loadItems();
    const second = c.loadItems();
    expect(c.itemsError,).toBe("",);
    release[0]!();
    await first;
    expect(c.itemsError,).toBe("",);
    expect(c.loadingItems,).toBe(true,);
    release[1]!();
    await second;
    expect(c.itemsError,).toBe("",);
    expect(c.loadingItems,).toBe(false,);
    expect(c.items,).toHaveLength(1,);
  });
});

describe("worldItems.addItem", () => {
  test("POSTs trimmed payload and reloads", async () => {
    mockFetch(201, { id: "item-2", },);
    const c = ctx({ newItemName: "  Potion  ", newItemCategory: "consumable", newItemRarity: "common", },);
    await c.addItem();
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/items",);
    expect(fetchCalls[0]!.opts?.method,).toBe("POST",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toMatchObject({
      name: "Potion",
      category: "consumable",
      rarity: "common",
    },);

    expect(c.newItemName,).toBe("",);
    expect(JSON.stringify(fetchCalls.map((f,) => f.url),),).toContain("/api/v1/worlds/w1/items",);
  });

  test("ignores empty name", async () => {
    const c = ctx({ newItemName: "", },);
    await c.addItem();
    expect(fetchCalls,).toHaveLength(0,);
  });
});

describe("worldItems.saveItem", () => {
  test("PUTs updated fields and reloads", async () => {
    mockFetch(200, sampleItems.data[0],);
    const c = ctx({
      items: [{ ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), },],
      expandedItem: "item-1",
      editItemName: "Iron Sword X",
      editItemCategory: "weapon",
      editItemRarity: "rare",
      editItemValue: "150",
      editItemWeight: "2",
    },);

    await c.saveItem("item-1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/items/item-1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("PUT",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toMatchObject({
      name: "Iron Sword X",
      rarity: "rare",
      value: 150,
      weight: 2,
    },);
  });
});

describe("worldItems.expandItem", () => {
  test("populates edit fields from the matching item", () => {
    const c = ctx({ items: [{ ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), },], },);
    c.expandItem("item-1",);
    expect(c.expandedItem,).toBe("item-1",);
    expect(c.editItemName,).toBe("Iron Sword",);
    expect(c.editItemCategory,).toBe("weapon",);
    expect(c.editItemValue,).toBe("120",);
  });

  test("toggling collapse clears expandedItem", () => {
    const c = ctx({ items: [{ ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), },], },);
    c.expandItem("item-1",);
    c.expandItem("item-1",);
    expect(c.expandedItem,).toBe("",);
  });
});

describe("worldItems.deleteItem", () => {
  test("DELETEs and reloads on confirm", async () => {
    mockFetch(200, {},);
    const c = ctx({ items: [{ ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), },], },);
    await c.deleteItem("item-1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/items/item-1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("DELETE",);
  });
});

describe("worldItems selection", () => {
  const rows = [
    { ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), id: "item-1", },
    { ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), id: "item-2", },
    { ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), id: "item-3", },
  ];

  test("toggleItemSelection supports plain and shift-range selection", () => {
    const c = ctx({ items: rows, },);
    c.toggleItemSelection("item-1",);
    expect(c.selectedItemIds,).toEqual(["item-1",],);
    expect(c.itemSelectionAnchor,).toBe("item-1",);
    c.toggleItemSelection("item-3", true,);
    expect(c.selectedItemIds,).toEqual(["item-1", "item-2", "item-3",],);
    c.toggleItemSelection("item-2",);
    expect(c.selectedItemIds,).toEqual(["item-1", "item-3",],);
  });

  test("selectAllItems and clearItemSelection reset the anchor", () => {
    const c = ctx({ items: rows, },);
    c.selectAllItems();
    expect(c.selectedItemIds,).toEqual(["item-1", "item-2", "item-3",],);
    c.clearItemSelection();
    expect(c.selectedItemIds,).toEqual([],);
    expect(c.itemSelectionAnchor,).toBeNull();
  });
});

describe("worldItems bulk delete", () => {
  const rows = [
    { ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), id: "item-1", },
    { ...(sampleItems.data[0] as (typeof sampleItems.data)[0]), id: "item-2", },
  ];

  test("bulkDeleteItems requires a second confirm before POSTing", async () => {
    const c = ctx({ items: rows, selectedItemIds: ["item-1", "item-2",], },);
    await c.bulkDeleteItems();
    expect(c.confirmBulkDeleteItems,).toBe(true,);
    expect(fetchCalls,).toHaveLength(0,);

    mockFetch(200, { ok: true, succeeded: ["item-1", "item-2",], failed: [], data: [], },);
    await c.bulkDeleteItems();
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/items/batch/delete",);
    expect(fetchCalls[0]!.opts?.method,).toBe("POST",);
    expect(JSON.parse(String(fetchCalls[0]!.opts?.body,),),).toEqual({ ids: ["item-1", "item-2",], },);
    expect(toasts,).toEqual([{ type: "success", message: "toasts.itemsDeleted", },],);
    expect(c.selectedItemIds,).toEqual([],);
    expect(c.confirmBulkDeleteItems,).toBe(false,);
    expect(c.bulkDeletingItems,).toBe(false,);
  });

  test("bulkDeleteItems keeps failed ids selected on partial failure", async () => {
    mockFetch(200, {
      ok: false,
      succeeded: ["item-1",],
      failed: [{ id: "item-2", reason: "not found", },],
      data: [],
    },);

    const c = ctx({ items: rows, selectedItemIds: ["item-1", "item-2",], },);
    await c.bulkDeleteItems();
    await c.bulkDeleteItems();
    expect(toasts,).toEqual([
      { type: "error", message: "toasts.bulkItemsPartialFailed", },
    ],);

    expect(c.selectedItemIds,).toEqual(["item-2",],);
    expect(fetchCalls.at(-1,)!.url,).toBe("/api/v1/worlds/w1/items",);
  });

  test("bulkDeleteItems toasts a generic error on a malformed 200 response", async () => {
    fetchHandler = () => new Response("not json", { status: 200, },);
    const c = ctx({ items: rows, selectedItemIds: ["item-1", "item-2",], },);
    await c.bulkDeleteItems();
    await c.bulkDeleteItems();

    expect(toasts,).toEqual([{ type: "error", message: "toasts.failed", },],);
    expect(c.selectedItemIds,).toEqual(["item-1", "item-2",],);
    expect(c.confirmBulkDeleteItems,).toBe(false,);
    expect(c.bulkDeletingItems,).toBe(false,);
    expect(fetchCalls,).toHaveLength(1,);
  });

  test("bulkDeleteItems toasts the server message on a rejected request and a network failure", async () => {
    fetchHandler = () => {
      throw Object.assign(new Error("HTTP 403",), { status: 403, body: { error: "Forbidden", }, },);
    };

    const c = ctx({ selectedItemIds: ["item-1",], },);
    await c.bulkDeleteItems();
    await c.bulkDeleteItems();
    expect(toasts,).toEqual([{ type: "error", message: "Forbidden", },],);

    toasts.length = 0;
    fetchHandler = () => {
      throw new Error("offline",);
    };

    await c.bulkDeleteItems();
    await c.bulkDeleteItems();
    expect(toasts,).toEqual([{ type: "error", message: "toasts.networkError", },],);
  });
});

describe("worldItems.loadInstances", () => {
  test("maps placed instances", async () => {
    mockFetch(200, [
      { id: "inst-1", item_id: "item-1", location_id: "loc-1", quantity: 3, visibility: "visible", created_at: "t", },
      { id: "inst-2", item_id: "item-1", location_id: null, quantity: 1, visibility: "visible", created_at: "t", },
    ],);

    const c = ctx();
    await c.loadInstances("item-1",);
    expect(c.instances,).toHaveLength(2,);
    expect(c.instances[0],).toMatchObject({ id: "inst-1", location_id: "loc-1", quantity: 3, },);
    expect(c.instances[1]!.location_id,).toBeNull();
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/items/item-1/instances",);
    expect(c.instancesLoaded,).toBe(true,);
  });

  test("locName resolves a placement location name", () => {
    const c = ctx();
    c.locations = [{ id: "loc-1", name: "Darkwood", description: null, parent_location_id: null, },];
    expect(c.locName("loc-1",),).toBe("Darkwood",);
    expect(c.locName(null,),).toBe("—",);
    expect(c.locName("nope",),).toBe("(unknown)",);
  });
});

describe("worldItems.placeInstance", () => {
  test("POSTs itemId/locationId/quantity and reloads", async () => {
    mockFetch(201, { id: "inst-1", },);
    const c = ctx({
      placeLocationId: "loc-1",
      placeQuantity: "5",
      locations: [{ id: "loc-1", name: "Darkwood", description: null, parent_location_id: null, },],
    },);

    await c.placeInstance("item-1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/item-instances",);
    expect(fetchCalls[0]!.opts?.method,).toBe("POST",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toMatchObject({
      itemId: "item-1",
      locationId: "loc-1",
      quantity: 5,
    },);

    expect(c.placeQuantity,).toBe("1",);
  });
});

describe("worldItems.destroyInstance", () => {
  test("DELETEs and reloads for the current expanded item", async () => {
    mockFetch(200, {},);
    const c = ctx({ expandedItem: "item-1", },);
    await c.destroyInstance("inst-1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/item-instances/inst-1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("DELETE",);
    expect(fetchCalls.map((f,) => f.url),).toContain("/api/v1/worlds/w1/items/item-1/instances",);
  });
});

describe("worldItems.buildGenerateBody", () => {
  test("omits blank optional filters and trims the seed", () => {
    const c = ctx({ genCategory: "", genRarity: "rare", genCount: 4, genSeed: "  seed-a  ", },);
    expect(c.buildGenerateBody(),).toEqual({ count: 4, rarity: "rare", seed: "seed-a", },);
  });
});

describe("worldItems preview flow", () => {
  const previewItems = {
    items: [
      {
        world_id: "w1",
        name: "Rare Iron Sword",
        category: "weapon",
        rarity: "rare",
        value: 150,
        weight: 3,
        name_conflict: true,
      },
    ],
  };

  test("previewGenerate pins a blank seed, POSTs the preview endpoint and maps items", async () => {
    mockFetch(200, previewItems,);
    const c = ctx({ genCount: 1, },);
    await c.previewGenerate();

    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/items/generate-preview",);
    expect(fetchCalls[0]!.opts?.method,).toBe("POST",);
    expect(c.genSeed.length,).toBeGreaterThan(0,);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toMatchObject({ seed: c.genSeed, count: 1, },);
    expect(c.previewItems,).toHaveLength(1,);
    expect(c.previewItems[0]!.name,).toBe("Rare Iron Sword",);
    expect(c.previewItems[0]!.name_conflict,).toBe(true,);
    expect(c.previewingItems,).toBe(false,);
  });

  test("confirmGenerateItems posts the exact preview body then reloads", async () => {
    fetchHandler = (url: string,) => {
      if (url.endsWith("/generate-preview",)) { return Response.json(previewItems, { status: 200, },); }
      if (url.endsWith("/items/generate",)) {
        return Response.json({ items: [{ id: "item-9", },], }, {
          status: 201,
        },);
      }

      return Response.json(sampleItems, { status: 200, },);
    };

    const c = ctx({ genCategory: "weapon", genRarity: "rare", genCount: 1, genSeed: "same-seed", },);
    await c.previewGenerate();
    await c.confirmGenerateItems();

    expect(fetchCalls.map((f,) => f.url),).toEqual([
      "/api/v1/worlds/w1/items/generate-preview",
      "/api/v1/worlds/w1/items/generate",
      "/api/v1/worlds/w1/items",
    ],);

    expect(fetchCalls[1]!.opts?.body,).toBe(fetchCalls[0]!.opts?.body,);
    expect(c.previewItems,).toHaveLength(0,);
    expect(c.showGenerateForm,).toBe(false,);
    expect(c.items,).toHaveLength(1,);
  });

  test("confirmGenerateItems is a no-op without a preview", async () => {
    const c = ctx();
    await c.confirmGenerateItems();
    expect(fetchCalls,).toHaveLength(0,);
  });
});
