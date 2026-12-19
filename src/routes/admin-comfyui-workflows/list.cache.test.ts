// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Node discovery caching on the admin workflow list/get routes.
 *
 * The routes read ComfyUI node classes through the shared bounded-TTL
 * discovery cache, so repeated operator calls do not each pay an
 * /object_info round trip, while an unreachable server stays uncached.
 */
import { afterAll, describe, expect, test, } from "bun:test";
import { clearCachedDiscovery, } from "../../generation/discovery-cache";
import type { ComfyUINodeInfo, } from "../../generation/providers/comfyui";
import { installedNodeClasses, } from "./list";
import { liveSnapshot, } from "./ui-ingest";

const PREFIX_KEY = "admin-comfyui-workflows";

/** Minimal /object_info payload: one node class. */
const K_SAMPLER: ComfyUINodeInfo = {
  name: "KSampler",
  display_name: "KSampler",
  category: "sampling",
  input: { required: { seed: ["INT",], }, },
  output: [],
  output_name: [],
};

const OBJECT_INFO = { KSampler: K_SAMPLER, };

/** Stub every /object_info request; returns the restore fn. */
function stubObjectInfo(behavior: () => Response,): () => void {
  const original = globalThis.fetch;
  const stubbed = async (input: Request | string | URL,) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/object_info",)) { return behavior(); }
    return original(input,);
  };

  globalThis.fetch = stubbed as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

describe("admin workflow node discovery caching", () => {
  afterAll(() => {
    clearCachedDiscovery(PREFIX_KEY,);
  },);

  test("repeated calls share one /object_info fetch within the TTL", async () => {
    let calls = 0;
    const restore = stubObjectInfo(() => {
      calls++;
      return Response.json(OBJECT_INFO,);
    },);

    try {
      clearCachedDiscovery(PREFIX_KEY,);
      const first = await installedNodeClasses();
      const second = await installedNodeClasses();
      expect(calls,).toBe(1,);
      expect(first,).toEqual([K_SAMPLER,],);
      expect(second,).toEqual(first,);
    } finally {
      restore();
      clearCachedDiscovery(PREFIX_KEY,);
    }
  });

  test("the ingest path and the list path share one /object_info fetch within the TTL", async () => {
    let calls = 0;
    const restore = stubObjectInfo(() => {
      calls++;
      return Response.json(OBJECT_INFO,);
    },);

    try {
      clearCachedDiscovery(PREFIX_KEY,);
      const listed = await installedNodeClasses();
      const ingest = await liveSnapshot();
      const relisted = await installedNodeClasses();
      expect(calls,).toBe(1,);
      expect(listed,).toEqual([K_SAMPLER,],);
      expect(ingest.ok,).toBe(true,);
      if (!ingest.ok) { throw new Error(ingest.error,); }
      expect(ingest.snapshot.KSampler?.input?.required ?? null,).toEqual({ seed: ["INT",], },);
      expect(relisted,).toEqual(listed,);
    } finally {
      restore();
      clearCachedDiscovery(PREFIX_KEY,);
    }
  });

  test("a failed discovery is not cached, so recovery needs no TTL wait", async () => {
    const restoreFail = stubObjectInfo(() => Response.json("boom", { status: 500, },));
    clearCachedDiscovery(PREFIX_KEY,);
    expect(await installedNodeClasses(),).toBeNull();
    restoreFail();

    let calls = 0;
    const restoreOk = stubObjectInfo(() => {
      calls++;
      return Response.json(OBJECT_INFO,);
    },);

    try {
      const nodes = await installedNodeClasses();
      expect(calls,).toBe(1,);
      expect(nodes,).toEqual([K_SAMPLER,],);
    } finally {
      restoreOk();
      clearCachedDiscovery(PREFIX_KEY,);
    }
  });
});
