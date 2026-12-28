// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import type { InventoryItem, } from "../inventory/inventory-grid";
import { chatInventoryFactory, inventory, inventoryFactory, stateFromActor, } from "./inventory";

// ── Mock apiFetch (inventory imports ./htmx) ──
type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({ data: [], },);

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: ((url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      return handler(url, opts,);
    }) satisfies ApiFetchMock,
  }),);
}

/** Drive the microtask queue so async `load()` chains resolve. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 25; i++) {
    const { promise, resolve, } = Promise.withResolvers<void>();
    queueMicrotask(() => {
      resolve();
    },);

    await promise;
  }
};

const sword = (overrides: Partial<InventoryItem> = {},): InventoryItem => ({
  id: "sword",
  name: "Iron Sword",
  itemType: "weapon",
  rarity: "common",
  quantity: 1,
  ...overrides,
});

const potion = (overrides: Partial<InventoryItem> = {},): InventoryItem => ({
  id: "potion",
  name: "Health Potion",
  itemType: "consumable",
  rarity: "uncommon",
  quantity: 3,
  ...overrides,
});

afterEach(() => {
  calls = [];
  handler = async () => Response.json({ data: [], },);
},);

describeOrSkip("inventory state", () => {
  test("load pulls the actor item list and clears gone selections", async () => {
    handler = async (url: string,) => {
      if (url === "/api/v1/actors/actor-1/items") {
        return Response.json({ data: [sword(), potion(),], },);
      }

      return Response.json({ data: [], },);
    };

    const state = stateFromActor("actor-1",);
    state.selectedId = "gone";
    await state.load();
    await flush();
    expect(state.items.map((item,) => item.id),).toEqual(["sword", "potion",],);
    expect(state.selectedId,).toBeNull();
    expect(state.loading,).toBe(false,);
    expect(state.loadError,).toBe("",);
  });

  test("load surfaces failures via loadError", async () => {
    handler = async () => Response.json({ message: "nope", }, { status: 500, },);
    const state = stateFromActor("actor-1",);
    await state.load();
    await flush();
    expect(state.loadError.length > 0,).toBe(true,);
    expect(state.loading,).toBe(false,);
  });

  test("visibleItems applies filter + sort; select ignores unknown ids", () => {
    const state = stateFromActor("actor-1",);
    state.items = [sword(), potion(),];
    state.sort = "rarity";
    expect(state.visibleItems().map((item,) => item.id),).toEqual(["potion", "sword",],);
    state.usableOnly = true;
    expect(state.visibleItems().map((item,) => item.id),).toEqual(["potion",],);
    state.select("nope",);
    expect(state.selectedId,).toBeNull();
    state.select("sword",);
    expect(state.selectedItem()?.id,).toBe("sword",);
  });

  test("toggleView flips grid/list", () => {
    const state = stateFromActor();
    state.toggleView();
    expect(state.view,).toBe("list",);
    state.toggleView();
    expect(state.view,).toBe("grid",);
  });

  test("equip posts then reloads; invalid transfer quantity short-circuits", async () => {
    const seen: string[] = [];
    handler = async (url: string,) => {
      seen.push(url,);
      return Response.json({ data: [sword({ equipped: "equipped", },),], },);
    };

    const state = stateFromActor("actor-1",);
    await state.equip("sword",);
    await flush();
    expect(seen[0],).toBe("/api/v1/actors/actor-1/items/sword/equip",);
    expect(seen,).toContain("/api/v1/actors/actor-1/items",);
    expect(state.error,).toBe("",);

    seen.length = 0;
    await state.transfer({ itemId: "sword", toActorId: "actor-2", quantity: 0, },);
    expect(seen,).toEqual([],);
    expect(state.error.length > 0,).toBe(true,);
  });

  test("unequip/drop/transfer hit their routes and reload", async () => {
    const seen: { url: string; opts: RequestInit }[] = [];
    handler = async (url: string, opts?: RequestInit,) => {
      seen.push({ url, opts: opts ?? {}, },);
      return Response.json({ data: [], },);
    };

    const state = stateFromActor("actor-1",);
    await state.unequip("sword",);
    await state.drop("sword",);
    await state.transfer({ itemId: "sword", toActorId: "actor-2", quantity: 2, },);
    await flush();
    expect(seen[0]?.url,).toBe("/api/v1/actors/actor-1/items/sword/unequip",);
    expect(seen[0]?.opts.method,).toBe("POST",);
    expect(seen[3]?.url,).toBe("/api/v1/actors/actor-1/items/sword",);
    expect(seen[3]?.opts.method,).toBe("DELETE",);
    expect(seen[6]?.url,).toBe("/api/v1/actors/actor-1/items/sword/transfer",);
    expect(JSON.parse(String(seen[6]?.opts.body ?? "{}",) as string,),).toEqual({
      toActorId: "actor-2",
      quantity: 2,
    },);
  });

  test("loadEquipped pulls snake_case rows; equip refreshes both lists", async () => {
    const seen: string[] = [];
    handler = async (url: string,) => {
      seen.push(url,);
      if (url === "/api/v1/actors/actor-1/items/equipped") {
        return Response.json([{ id: "sword", name: "Iron Sword", item_type: "weapon", equipped: "equipped", },],);
      }

      return Response.json({ data: [], },);
    };

    const state = stateFromActor("actor-1",);
    await state.loadEquipped();
    await flush();
    expect(state.equipped.map((item,) => item.id),).toEqual(["sword",],);
    expect(state.equipped[0]?.itemType,).toBe("weapon",);
    expect(state.equippedLoading,).toBe(false,);
    expect(state.equippedError,).toBe("",);

    seen.length = 0;
    await state.equip("sword",);
    await flush();
    expect(seen,).toContain("/api/v1/actors/actor-1/items/equipped",);
  });

  test("loadEquipped surfaces failures via equippedError", async () => {
    handler = async () => Response.json({ message: "nope", }, { status: 500, },);
    const state = stateFromActor("actor-1",);
    await state.loadEquipped();
    await flush();
    expect(state.equippedError.length > 0,).toBe(true,);
    expect(state.equippedLoading,).toBe(false,);
    expect(state.equipped,).toEqual([],);
  });

  test("setActorId clears equipped rows", () => {
    const state = stateFromActor("actor-1",);
    state.equipped = [sword(),];
    state.setActorId("actor-2",);
    expect(state.equipped,).toEqual([],);
  });

  test("moveSelection walks the visible list, clamps, seeds from ends, and focuses the row", () => {
    const state = stateFromActor("actor-1",);
    state.items = [sword(), potion(),];
    state.sort = "rarity"; // visible order: potion, sword
    let focusedId = "";
    const panel = {
      querySelector: (selector: string,) =>
        selector.includes("potion",) || selector.includes("sword",)
          ? {
            querySelector: () => ({
              focus: () => {
                focusedId = selector;
              },
            }),
          }
          : null,
    };

    // No selection yet: ↓ picks the first visible row, ↑ the last.
    state.moveSelection(1, panel as unknown as ParentNode,);
    expect(state.selectedId,).toBe("potion",);
    expect(focusedId,).toContain("potion",);

    state.moveSelection(1, panel as unknown as ParentNode,);
    expect(state.selectedId,).toBe("sword",);
    expect(focusedId,).toContain("sword",);

    // Clamps at the end of the list.
    state.moveSelection(1, panel as unknown as ParentNode,);
    expect(state.selectedId,).toBe("sword",);

    state.moveSelection(-1, panel as unknown as ParentNode,);
    expect(state.selectedId,).toBe("potion",);
    state.moveSelection(-1, panel as unknown as ParentNode,);
    expect(state.selectedId,).toBe("potion",);

    // Selection outside the visible set (filtered out) restarts from the ends.
    state.items = [sword(),];
    state.selectedId = "potion";
    state.moveSelection(-1,);
    expect(state.selectedId,).toBe("sword",);

    // Empty list is a no-op.
    state.items = [];
    state.moveSelection(1,);
    expect(state.selectedId,).toBeNull();
  });

  test("toggleItemSelection, selectAllVisibleItems and clearItemSelection manage selection", () => {
    const state = stateFromActor("actor-1",);
    state.items = [sword(), potion(),];
    state.sort = "rarity";
    state.toggleItemSelection("potion",);
    expect(state.selectedIds,).toEqual(["potion",],);
    state.toggleItemSelection("sword", true,);
    expect(state.selectedIds,).toEqual(["potion", "sword",],);
    state.clearItemSelection();
    expect(state.selectedIds,).toEqual([],);
    state.usableOnly = true; // visible: potion only
    state.selectAllVisibleItems();
    expect(state.selectedIds,).toEqual(["potion",],);
  });

  test("bulkDeleteItems arms on first click and disarms on selection change or clear", async () => {
    const state = stateFromActor("actor-1",);
    state.items = [sword(), potion(),];
    state.selectedIds = ["sword", "potion",];

    await state.bulkDeleteItems();
    expect(state.confirmBulkDelete,).toBe(true,);
    expect(calls,).toEqual([],);

    state.toggleItemSelection("potion",);
    expect(state.confirmBulkDelete,).toBe(false,);

    await state.bulkDeleteItems();
    expect(state.confirmBulkDelete,).toBe(true,);
    state.clearItemSelection();
    expect(state.confirmBulkDelete,).toBe(false,);
    expect(calls,).toEqual([],);
  });

  test("bulkDeleteItems deletes on the second click, clears selection and reloads", async () => {
    const seen: { url: string; opts: RequestInit }[] = [];
    handler = async (url: string, opts?: RequestInit,) => {
      seen.push({ url, opts: opts ?? {}, },);
      if (url === "/api/v1/actors/actor-1/items/batch/delete") {
        return Response.json({ ok: true, succeeded: ["sword", "potion",], failed: [], },);
      }

      return Response.json({ data: [sword(), potion(),], },);
    };

    const state = stateFromActor("actor-1",);
    state.selectedIds = ["sword", "potion",];
    await state.bulkDeleteItems();
    expect(state.confirmBulkDelete,).toBe(true,);
    expect(seen,).toEqual([],);
    await state.bulkDeleteItems();
    await flush();
    const post = seen.find((c,) => c.url.endsWith("/batch/delete",));
    expect(post?.opts.method,).toBe("POST",);
    expect(JSON.parse(String(post?.opts.body,),),).toEqual({ ids: ["sword", "potion",], },);
    expect(state.selectedIds,).toEqual([],);
    expect(state.confirmBulkDelete,).toBe(false,);
    expect(state.error,).toBe("",);
    expect(seen.map((c,) => c.url),).toContain("/api/v1/actors/actor-1/items",);
    expect(seen.map((c,) => c.url),).toContain("/api/v1/actors/actor-1/items/equipped",);
  });

  test("bulkDeleteItems keeps only failed ids selected on partial failure", async () => {
    handler = async (url: string,) => {
      if (url.endsWith("/batch/delete",)) {
        return Response.json({
          ok: false,
          succeeded: ["sword",],
          failed: [{ id: "potion", reason: "equipped", },],
        },);
      }

      return Response.json({ data: [potion(),], },);
    };

    const state = stateFromActor("actor-1",);
    state.selectedIds = ["sword", "potion",];
    await state.bulkDeleteItems();
    await state.bulkDeleteItems();
    await flush();
    expect(state.selectedIds,).toEqual(["potion",],);
    expect(state.confirmBulkDelete,).toBe(false,);
    expect(state.error,).toBe("toasts.failed",);
  });

  test("bulkDeleteItems surfaces non-ok and network errors without dropping selection", async () => {
    handler = async () => Response.json({ error: "forbidden", }, { status: 403, },);
    const state = stateFromActor("actor-1",);
    state.selectedIds = ["sword",];
    await state.bulkDeleteItems();
    expect(calls,).toEqual([],);
    await state.bulkDeleteItems();
    expect(state.accessDenied,).toBe(true,);
    expect(state.error,).toBe("status.inventoryDropFailed",);
    expect(state.selectedIds,).toEqual(["sword",],);
    expect(state.confirmBulkDelete,).toBe(false,);

    handler = async () => {
      throw new Error("offline",);
    };

    await state.bulkDeleteItems();
    await state.bulkDeleteItems();
    expect(state.error,).toBe("toasts.networkError",);
    expect(state.bulkDeleting,).toBe(false,);
    expect(state.confirmBulkDelete,).toBe(false,);
  });
},);

describeOrSkip("chat inventory scope", () => {
  const doc = globalThis.document as unknown as { querySelector: (sel: string,) => unknown };
  const originalQuerySelector = doc.querySelector;
  const originalAlpine = (globalThis as unknown as { Alpine?: unknown }).Alpine;

  afterEach(() => {
    doc.querySelector = originalQuerySelector;
    (globalThis as unknown as { Alpine?: unknown }).Alpine = originalAlpine;
  },);

  /** Fake chatState root; both actor sources are server-rendered chat membership. */
  function mockChatScope(
    character: { id: string } | null,
    participants: { actor_id: string; display_name?: string }[] = [],
  ): void {
    doc.querySelector = (sel: string,) => sel === "[x-data='chatState()']" ? { _chatStateRoot: true, } : null;
    (globalThis as unknown as { Alpine?: unknown }).Alpine = {
      $data: () => ({ activeChat: "c1", currentCharacter: character, _participants: participants, }),
    };
  }

  test("starts closed and actor-less without fetching", () => {
    const state = chatInventoryFactory();
    expect(state.open,).toBe(false,);
    expect(state.actorId,).toBeNull();
    expect(state._invActorId,).toBe("",);
    expect(calls,).toEqual([],);
  });

  test("toggle resolves the active character and loads both lists", async () => {
    mockChatScope({ id: "actor-1", },);
    handler = async (url: string,) =>
      url.endsWith("/equipped",)
        ? Response.json([{ id: "sword", name: "Iron Sword", item_type: "weapon", equipped: "equipped", },],)
        : Response.json({ data: [sword(),], },);

    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    expect(state.open,).toBe(true,);
    expect(state.actorId,).toBe("actor-1",);
    expect(state.items.map((item,) => item.id),).toEqual(["sword",],);
    expect(state.equipped.map((item,) => item.id),).toEqual(["sword",],);
    expect(calls.map((call,) => call.url),).toContain("/api/v1/actors/actor-1/items/equipped",);
  });

  test("falls back to the first chat participant", async () => {
    mockChatScope(null, [{ actor_id: "actor-2", },],);
    handler = async () => Response.json({ data: [potion(),], },);
    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    expect(state.actorId,).toBe("actor-2",);
    expect(state.items.map((item,) => item.id),).toEqual(["potion",],);
  });

  test("selecting a group participant routes reads and writes to that actor", async () => {
    mockChatScope({ id: "actor-1", }, [
      { actor_id: "actor-1", display_name: "Alice", },
      { actor_id: "actor-2", display_name: "Bob", },
      { actor_id: "actor-3", display_name: "Carol", },
    ],);

    const seen: string[] = [];
    handler = async (url: string,) => {
      seen.push(url,);
      return Response.json({ data: [sword(),], },);
    };

    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    expect(state.actorId,).toBe("actor-1",);
    expect(state.participants.map((participant,) => participant.displayName),).toEqual(["Alice", "Bob", "Carol",],);

    seen.length = 0;
    await state.selectActor("actor-2",);
    await flush();
    expect(state.actorId,).toBe("actor-2",);
    expect(state._invActorId,).toBe("actor-2",);
    expect(seen,).toContain("/api/v1/actors/actor-2/items",);
    expect(seen,).toContain("/api/v1/actors/actor-2/items/equipped",);

    seen.length = 0;
    await state.equip("sword",);
    await state.transfer({ itemId: "sword", toActorId: "actor-3", quantity: 1, },);
    await flush();
    expect(seen,).toContain("/api/v1/actors/actor-2/items/sword/equip",);
    expect(seen,).toContain("/api/v1/actors/actor-2/items/sword/transfer",);
    expect(seen.every((url,) => url.startsWith("/api/v1/actors/actor-2/",)),).toBe(true,);
  });

  test("a denied selected participant hides the panel", async () => {
    mockChatScope({ id: "actor-1", }, [
      { actor_id: "actor-1", display_name: "Alice", },
      { actor_id: "actor-2", display_name: "Bob", },
    ],);

    const seen: string[] = [];
    handler = async (url: string,) => {
      seen.push(url,);
      return url.startsWith("/api/v1/actors/actor-2/",)
        ? Response.json({ message: "nope", }, { status: 403, },)
        : Response.json({ data: [sword(),], },);
    };

    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    await state.selectActor("actor-2",);
    expect(state.accessDenied,).toBe(true,);
    expect(seen,).not.toContain("/api/v1/actors/actor-2/items/equipped",);
  });

  test("missing actor hides the panel without any request", async () => {
    mockChatScope(null,);
    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    expect(state.unavailable,).toBe(true,);
    expect(calls,).toEqual([],);
  });

  test("403 marks access denied and skips the equipped fetch", async () => {
    mockChatScope({ id: "actor-x", },);
    handler = async () => Response.json({ message: "nope", }, { status: 403, },);
    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    expect(state.accessDenied,).toBe(true,);
    expect(calls.map((call,) => call.url),).toEqual(["/api/v1/actors/actor-x/items",],);
  });

  test("chat mutations reuse the actor-items routes and refresh both lists", async () => {
    mockChatScope({ id: "actor-1", },);
    const seen: string[] = [];
    handler = async (url: string,) => {
      seen.push(url,);
      return Response.json({ data: [sword(),], },);
    };

    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    seen.length = 0;
    await state.equip("sword",);
    await flush();
    expect(seen[0],).toBe("/api/v1/actors/actor-1/items/sword/equip",);
    expect(seen,).toContain("/api/v1/actors/actor-1/items/equipped",);
  });

  test("selects any group participant for both lists, equip and transfer", async () => {
    mockChatScope(null, [
      { actor_id: "actor-1", },
      { actor_id: "actor-2", },
      { actor_id: "actor-3", },
    ],);

    handler = async (url: string,) =>
      url.endsWith("/equipped",)
        ? Response.json([{ id: "sword", name: "Iron Sword", item_type: "weapon", equipped: "equipped", },],)
        : Response.json({ data: [sword(),], },);

    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    calls.length = 0;

    await state.selectActor("actor-2",);
    await flush();
    expect(state.actorId,).toBe("actor-2",);
    expect(state._invActorId,).toBe("actor-2",);
    expect(calls.map((call,) => call.url),).toEqual([
      "/api/v1/actors/actor-2/items",
      "/api/v1/actors/actor-2/items/equipped",
    ],);

    calls.length = 0;
    await state.equip("sword",);
    await flush();
    expect(calls[0]?.url,).toBe("/api/v1/actors/actor-2/items/sword/equip",);

    calls.length = 0;
    await state.transfer({ itemId: "sword", toActorId: "actor-3", quantity: 1, },);
    await flush();
    expect(calls[0]?.url,).toBe("/api/v1/actors/actor-2/items/sword/transfer",);
    expect(JSON.parse(String(calls[0]?.opts.body,),),).toEqual({ toActorId: "actor-3", quantity: 1, },);
  });

  test("selecting a denied participant keeps the panel hidden", async () => {
    mockChatScope(null, [{ actor_id: "actor-1", }, { actor_id: "denied", },],);
    handler = async (url: string,) =>
      url.includes("/denied/",)
        ? Response.json({ message: "nope", }, { status: 403, },)
        : Response.json({ data: [sword(),], },);

    const state = chatInventoryFactory();
    state.toggle();
    await flush();
    calls.length = 0;

    await state.selectActor("denied",);
    await flush();
    expect(state.accessDenied,).toBe(true,);
    expect(calls.map((call,) => call.url),).toEqual(["/api/v1/actors/denied/items",],);
  });
},);

describe("inventory scope", () => {
  test("inventoryFactory scopes a panel to one actor", () => {
    const state = inventoryFactory("actor-9",);
    expect(state._invActorId,).toBe("actor-9",);
    expect(state.items,).toEqual([],);
    expect(state.visibleItems(),).toEqual([],);
  });

  test("the shared inventory scope starts actor-less", () => {
    expect(inventory._invActorId,).toBeNull();
    expect(inventory.items,).toEqual([],);
  });
});
