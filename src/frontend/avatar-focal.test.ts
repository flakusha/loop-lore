// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Focal loader tests: explicit-row extraction, clamping, per-asset memoization
 * (including cached failures), and the explicit query the fetcher sends.
 * No network: every fetch is injected or stubbed.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import {
  avatarCircleObjectPosition,
  createFocalLoader,
  focalFromExplicitRow,
  focalObjectPosition,
  makeExplicitRowFetcher,
} from "./avatar-focal";

describe("focalFromExplicitRow", () => {
  test("nulls a row without a focal point", () => {
    expect(focalFromExplicitRow({},),).toBeNull();
    expect(focalFromExplicitRow(null,),).toBeNull();
  });

  test("clamps into 0..1", () => {
    expect(focalFromExplicitRow({ focal_point_x: -0.2, focal_point_y: 1.5, },),).toEqual({ x: 0, y: 1, },);
  });

  test("rejects non-finite values", () => {
    expect(focalFromExplicitRow({ focal_point_x: Number.NaN, focal_point_y: 0.5, },),).toBeNull();
  });
});

describe("focalObjectPosition", () => {
  test("is empty for no anchor and percent for an anchor", () => {
    expect(focalObjectPosition(null,),).toBe("",);
    expect(focalObjectPosition({ x: 0.25, y: 0.5, },),).toBe("25% 50%",);
  });
});

describe("createFocalLoader", () => {
  test("fetches once per asset id", async () => {
    let fetches = 0;
    const load = createFocalLoader(async () => {
      fetches += 1;
      return { focal_point_x: 0.25, focal_point_y: 0.75, };
    },);

    expect(await load("a",),).toEqual({ x: 0.25, y: 0.75, },);
    expect(await load("a",),).toEqual({ x: 0.25, y: 0.75, },);
    expect(fetches,).toBe(1,);
  });

  test("caches failures as null", async () => {
    let fetches = 0;
    const load = createFocalLoader(async () => {
      fetches += 1;
      throw new Error("offline",);
    },);

    expect(await load("a",),).toBeNull();
    expect(await load("a",),).toBeNull();
    expect(fetches,).toBe(1,);
  });
});

describe("makeExplicitRowFetcher", () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    (globalThis as { document: unknown }).document = originalDocument;
  },);

  test("requests the explicit context row", async () => {
    // fe-fetch reads the CSRF token from the document; no meta tag here.
    (globalThis as { document: unknown }).document = { querySelector: () => null, cookie: "", };
    const urls: string[] = [];
    globalThis.fetch = (async (url: string,) => {
      urls.push(url,);
      return new Response(JSON.stringify({ focal_point_x: 0.1, focal_point_y: 0.2, },), { status: 200, },);
    }) as unknown as typeof fetch;

    const row = await makeExplicitRowFetcher("chat_bubble",)("a1",);
    expect(urls[0],).toContain("/api/v1/assets/a1/transform?context=chat_bubble&explicit=1",);
    expect(row,).toEqual({ focal_point_x: 0.1, focal_point_y: 0.2, },);
  });

  test("returns null on a non-OK response", async () => {
    (globalThis as { document: unknown }).document = { querySelector: () => null, cookie: "", };
    globalThis.fetch = (async () => new Response("", { status: 404, },)) as unknown as typeof fetch;
    expect(await makeExplicitRowFetcher("avatar_circle",)("a1",),).toBeNull();
  });
});

describe("avatarCircleObjectPosition", () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    (globalThis as { document: unknown }).document = originalDocument;
  },);

  test("starts the explicit fetch and returns the resolved object-position", async () => {
    const urls: string[] = [];
    (globalThis as { document: unknown }).document = { querySelector: () => null, cookie: "", };
    globalThis.fetch = (async (url: string,) => {
      urls.push(url,);
      return new Response(JSON.stringify({ focal_point_x: 0.25, focal_point_y: 0.75, },), { status: 200, },);
    }) as unknown as typeof fetch;

    let known: Record<string, string> = {};
    const commit = (update: (prev: Record<string, string>,) => Record<string, string>,) => {
      known = update(known,);
    };

    expect(avatarCircleObjectPosition("thumb-1", known, commit,),).toBe("",);
    await new Promise((resolve,) => setTimeout(resolve, 0,));
    expect(urls[0],).toContain("/api/v1/assets/thumb-1/transform?context=avatar_circle&explicit=1",);
    expect(known["thumb-1"],).toBe("25% 75%",);
    expect(avatarCircleObjectPosition("thumb-1", known, commit,),).toBe("25% 75%",);
  });

  test("merges concurrent resolutions at commit time", async () => {
    (globalThis as { document: unknown }).document = { querySelector: () => null, cookie: "", };
    globalThis.fetch = (async (url: string,) => {
      const id = /assets\/([^/]+)\/transform/u.exec(url,)?.[1];
      const x = id === "thumb-a" ? 0.1 : 0.2;
      return new Response(JSON.stringify({ focal_point_x: x, focal_point_y: 0.5, },), { status: 200, },);
    }) as unknown as typeof fetch;

    let known: Record<string, string> = {};
    const commit = (update: (prev: Record<string, string>,) => Record<string, string>,) => {
      known = update(known,);
    };

    avatarCircleObjectPosition("thumb-a", known, commit,);
    avatarCircleObjectPosition("thumb-b", known, commit,);
    await new Promise((resolve,) => setTimeout(resolve, 0,));

    expect(known["thumb-a"],).toBe("10% 50%",);
    expect(known["thumb-b"],).toBe("20% 50%",);
  });

  test("returns empty for a missing asset id", () => {
    expect(avatarCircleObjectPosition(null, {}, () => {},),).toBe("",);
  });
});
