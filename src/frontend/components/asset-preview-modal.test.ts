// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Async-ordering regression for the gallery asset preview: a slow response
 * for an earlier click must not open a stale asset after a newer click.
 */
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";

let feHandler: ((url: string,) => Response | Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("../fe-fetch", () => ({
    feFetch: async (url: string,) => feHandler ? feHandler(url,) : new Response("{}", { status: 404, },),
    getCsrfToken: () => "",
  }),);
}

// Static import would evaluate before the gated mock.module above; this test
// intentionally controls module-load order.
const { assetPreviewModal, openAssetPreviewById, } = await import("./asset-preview-modal");

function jsonResponse(body: unknown,): Response {
  return new Response(JSON.stringify(body,), { status: 200, },);
}

interface OpenedAsset {
  id?: string;
  url?: string;
}

let opened: OpenedAsset[];
let toasts: string[];

const host = globalThis as unknown as Record<string, unknown>;
const originals: Record<string, unknown> = {
  document: host.document,
  Alpine: host.Alpine,
  HTMLElement: host.HTMLElement,
  showToast: host.showToast,
  t: host.t,
};

beforeEach(() => {
  opened = [];
  toasts = [];
  feHandler = null;

  const modal = {};
  host.document = {
    activeElement: null,
    querySelector: (selector: string,) => selector === "#asset-preview-modal" ? modal : null,
  };

  host.HTMLElement = class {};
  host.Alpine = {
    $data: () => ({ open: (asset: OpenedAsset,) => opened.push(asset,), }),
  };

  host.showToast = (type: string, message: string,) => {
    toasts.push(`${type}:${message}`,);
  };

  host.t = (key: string,) => key;
},);

afterEach(() => {
  for (const [key, value,] of Object.entries(originals,)) { host[key] = value; }
},);

describeOrSkip("openAssetPreviewById", () => {
  test("a slow earlier response cannot open a stale asset after a newer click", async () => {
    const old = Promise.withResolvers<Response>();
    const fresh = Promise.withResolvers<Response>();
    feHandler = (url,) => url === "/api/v1/assets/new" ? fresh.promise : old.promise;

    const oldRequest = openAssetPreviewById("old",);
    const newRequest = openAssetPreviewById("new",);

    fresh.resolve(jsonResponse({ id: "new", },),);
    await newRequest;
    old.resolve(jsonResponse({ id: "old", },),);
    await oldRequest;

    expect(opened.map((asset,) => asset.id),).toEqual(["new",],);
    expect(opened[0]!.url,).toBe("/api/v1/assets/new/raw",);
    expect(toasts,).toEqual([],);
  });

  test("encodes the asset id in the fetch and preview URL", async () => {
    const id = "a/1?x y";
    const encoded = "/api/v1/assets/a%2F1%3Fx%20y";
    let requested = "";
    feHandler = (url,) => {
      requested = url;
      return url === encoded ? jsonResponse({ id, filename: "f.png", },) : new Response("{}", { status: 404, },);
    };

    await openAssetPreviewById(id,);

    expect(requested,).toBe(encoded,);
    expect(opened.map((asset,) => asset.id),).toEqual([id,],);
    expect(opened[0]!.url,).toBe(`${encoded}/raw`,);
    expect(toasts,).toEqual([],);
  });
},);

function previewState(assetId: string,) {
  const state = assetPreviewModal();
  state.asset = { id: assetId, };
  return state;
}

describeOrSkip("findSimilar", () => {
  test("lists matches with their Hamming distance", async () => {
    const matches = [
      { id: "close", phash: "dhash8x8:v1:0000000000000000", distance: 2, },
      { id: "far", phash: "dhash8x8:v1:ffffffffffffffff", distance: 9, },
    ];

    let requested = "";
    feHandler = (url,) => {
      requested = url;
      return jsonResponse(matches,);
    };

    const state = previewState("a/1",);
    await state.findSimilar();

    expect(requested,).toBe("/api/v1/assets/a%2F1/similar",);
    expect(state.similar,).toEqual(matches,);
    expect(state.similarError,).toBeNull();
    expect(state.similarLoading,).toBe(false,);
  });

  test("an empty result renders the empty state", async () => {
    feHandler = () => jsonResponse([],);

    const state = previewState("src",);
    await state.findSimilar();

    expect(state.similar,).toEqual([],);
    expect(state.similarError,).toBeNull();
  });

  test("a non-owner 404 surfaces the error state, not matches", async () => {
    // feFetch throws on non-2xx; the route answers a non-owner with the same
    // 404 as a missing asset, so the UI can only show a generic failure.
    feHandler = () => {
      throw new Error("Asset not found",);
    };

    const state = previewState("someone-elses",);
    await state.findSimilar();

    expect(state.similar,).toBeNull();
    expect(state.similarError,).toBe("gallery.findSimilarFailed",);
    expect(state.similarLoading,).toBe(false,);
  });
},);

describeOrSkip("metadata, links, and review extras", () => {
  test("saveMetadata patches the asset and syncs the open payload", async () => {
    let requested = "";
    feHandler = (url,) => {
      requested = url;
      return jsonResponse({ id: "a1", ok: true, },);
    };

    const state = previewState("a1",);
    state.metaDraft = { alt_text: "new desc", license: "MIT", attribution: "me", visibility: "shared", };
    await state.saveMetadata();

    expect(requested,).toBe("/api/v1/assets/a1",);
    expect(state.asset?.alt_text,).toBe("new desc",);
    expect(state.asset?.license,).toBe("MIT",);
    expect(state.asset?.visibility,).toBe("shared",);
    expect(state.metaSaving,).toBe(false,);
    expect(toasts,).toEqual(["success:gallery.metadataSaved",],);
  });

  test("cancelMetadata restores the draft from the open asset", () => {
    const state = previewState("a1",);
    state.asset!.alt_text = "orig";
    state.asset!.license = "CC0";
    state.metaDraft = { alt_text: "changed", license: "", attribution: "", visibility: "public", };

    state.cancelMetadata();

    expect(state.metaDraft.alt_text,).toBe("orig",);
    expect(state.metaDraft.license,).toBe("CC0",);
  });

  test("loadLinks and unlinkLink round-trip the links routes", async () => {
    const character = { entity_type: "character", entity_id: "c1", label: "Hero", };
    const scene = { entity_type: "scene", entity_id: "s1", label: null, };
    feHandler = (url,) => {
      if (url.endsWith("/links",)) { return jsonResponse([character, scene,],); }
      if (url.endsWith("/links/c1",)) { return new Response(null, { status: 204, },); }
      if (url.endsWith("/review",)) { return jsonResponse({ state: "flagged", },); }
      return new Response("{}", { status: 404, },);
    };

    const state = previewState("a1",);
    await state.loadLinks();
    expect(state.links,).toEqual([character, scene,],);
    expect(state.reviewState,).toBe("flagged",);
    expect(state.canReview,).toBe(true,);

    await state.unlinkLink("c1",);
    expect(state.links,).toEqual([scene,],);
  });

  test("reviewAction updates the badge state from the route response", async () => {
    feHandler = (url,) => {
      if (url.endsWith("/review/approve",)) { return jsonResponse({ state: "approved", },); }
      if (url.endsWith("/review/flag",)) { return jsonResponse({ state: "flagged", },); }
      return new Response("{}", { status: 404, },);
    };

    const state = previewState("a1",);
    await state.reviewAction("flag",);
    expect(state.reviewState,).toBe("flagged",);
    expect(state.canReview,).toBe(false,);

    await state.reviewAction("approve",);
    expect(state.reviewState,).toBe("approved",);
    // The server accepted a decision, so this caller is a reviewer.
    expect(state.canReview,).toBe(true,);
  });
},);
