// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the world-items instances mixin: row normalisation, the stale
 * load guard, and the malformed-body path.
 */
import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { worldItemsInstances, } from "./world-items-instances";
import type { WorldEditState, } from "./world-types";

// The mixin uses `apiFetch` / `showToast` / `confirm` as declared browser
// globals (see world-items.test.ts), so the globals are stubbed directly.
let fetchHandler: ((url: string,) => Response | Promise<Response>) | null = null;

const originalApiFetch = (globalThis as Record<string, unknown>).apiFetch;
const originalShowToast = (globalThis as Record<string, unknown>).showToast;

interface InstancesCtx extends WorldEditState {
  _instancesLoadToken: number;
  loadInstances(itemId: string,): Promise<void>;
}

function ctx(): InstancesCtx {
  return { ...(worldItemsInstances as unknown as WorldEditState), worldId: "w1", } as InstancesCtx;
}

beforeEach(() => {
  fetchHandler = null;
  (globalThis as Record<string, unknown>).apiFetch = async (url: string | URL,) => {
    if (!fetchHandler) { return new Response("{}", { status: 500, },); }
    return await fetchHandler(String(url,),);
  };

  (globalThis as Record<string, unknown>).showToast = () => {};
},);

afterEach(() => {
  fetchHandler = null;
  (globalThis as Record<string, unknown>).apiFetch = originalApiFetch;
  (globalThis as Record<string, unknown>).showToast = originalShowToast;
},);

describe("worldItemsInstances.loadInstances", () => {
  test("normalises a data envelope into instance rows and marks the list loaded", async () => {
    fetchHandler = () =>
      Response.json({
        data: [
          { id: "i1", item_id: "item-1", location_id: "loc-1", quantity: 2, },
          { id: "i2", },
        ],
      },);

    const c = ctx();
    await c.loadInstances("item-1",);

    expect(c.instances,).toEqual([
      {
        id: "i1",
        item_id: "item-1",
        location_id: "loc-1",
        owner_actor_id: null,
        quantity: 2,
        visibility: "visible",
        created_at: "",
      },
      {
        id: "i2",
        item_id: "item-1",
        location_id: null,
        owner_actor_id: null,
        quantity: 1,
        visibility: "visible",
        created_at: "",
      },
    ],);

    expect(c.instancesLoaded,).toBe(true,);
    expect(c.loadingInstances,).toBe(false,);
  });

  test("a newer load supersedes an in-flight one (stale response discarded)", async () => {
    let releaseFirst: () => void = () => {};
    const gate = new Promise<void>((resolve,) => {
      releaseFirst = resolve;
    },);

    let firstStarted: () => void = () => {};
    const firstInFlight = new Promise<void>((resolve,) => {
      firstStarted = resolve;
    },);

    let calls = 0;
    fetchHandler = () => {
      calls++;
      if (calls === 1) {
        firstStarted();
        return gate.then(() => Response.json({ data: [{ id: "stale", },], },));
      }

      return Response.json({ data: [{ id: "fresh", },], },);
    };

    const c = ctx();
    const first = c.loadInstances("item-1",);
    await firstInFlight;
    await c.loadInstances("item-2",);
    releaseFirst();
    await first;

    expect(c.instances.map((row,) => row.id),).toEqual(["fresh",],);
    expect(c.loadingInstances,).toBe(false,);
  });

  test("a malformed body leaves the list unloaded without throwing", async () => {
    fetchHandler = () => new Response("not json", { status: 200, },);

    const c = ctx();
    await c.loadInstances("item-1",);

    expect(c.instancesLoaded,).toBe(false,);
    expect(c.loadingInstances,).toBe(false,);
  });

  test("sets a visible error on non-2xx or thrown fetch and clears it on retry", async () => {
    fetchHandler = () => Response.json({ error: "denied", }, { status: 403, },);
    const c = ctx();
    await c.loadInstances("item-1",);
    expect(c.instancesError,).toBe("Failed to load",);
    expect(c.instancesLoaded,).toBe(false,);

    fetchHandler = () => {
      throw Object.assign(new Error("HTTP 503",), { status: 503, body: { message: "instances offline", }, },);
    };

    await c.loadInstances("item-1",);
    expect(c.instancesError,).toBe("instances offline",);

    fetchHandler = () => Response.json({ data: [], },);
    await c.loadInstances("item-1",);
    expect(c.instancesError,).toBe("",);
    expect(c.instancesLoaded,).toBe(true,);
  });
});
