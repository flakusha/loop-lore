// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for asset-preview-state: draft build/reset, sequence-guarded
 * extras load, and metadata/link/review host transitions.
 */
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import type { AssetLinkLike, } from "./asset-preview-extras";
import type { PreviewExtrasHost, } from "./asset-preview-state";

type Handler = (url: string, options?: RequestInit,) => Response | Promise<Response>;

let handler: Handler | null = null;

if (ISOLATED) {
  mock.module("../fe-fetch", () => ({
    feFetch: async (url: string, options?: RequestInit,) =>
      handler ? handler(url, options,) : new Response("{}", { status: 404, },),
    getCsrfToken: () => "",
  }),);
}

const {
  cancelHostMetadata,
  draftFromAsset,
  invalidatePreviewExtras,
  loadPreviewExtras,
  resetPreviewExtras,
  reviewHostAction,
  saveHostMetadata,
  unlinkHostLink,
} = await import("./asset-preview-state");

function jsonResponse(body: unknown, status = 200,): Response {
  return new Response(JSON.stringify(body,), { status, },);
}

const host = globalThis as unknown as Record<string, unknown>;
const originals: Record<string, unknown> = {
  Alpine: host.Alpine,
  showToast: host.showToast,
  t: host.t,
};

let toasts: string[];

function makeHost(overrides: Partial<PreviewExtrasHost> = {},): PreviewExtrasHost {
  return {
    asset: { id: "a1", alt_text: "orig", license: "MIT", attribution: "me", visibility: "shared", },
    metaDraft: { alt_text: "", license: "", attribution: "", visibility: "public", },
    metaSaving: false,
    links: null,
    linksError: null,
    reviewState: null,
    canReview: false,
    ...overrides,
  };
}

beforeEach(() => {
  toasts = [];
  handler = null;
  host.Alpine = undefined;
  host.showToast = (type: string, message: string,) => {
    toasts.push(`${type}:${message}`,);
  };

  host.t = (key: string,) => key;
},);

afterEach(() => {
  for (const [key, value,] of Object.entries(originals,)) { host[key] = value; }
},);

describeOrSkip("asset-preview-state", () => {
  test("draftFromAsset maps fields and defaults the rest", () => {
    expect(draftFromAsset({ alt_text: "d", license: "MIT", attribution: "me", visibility: "private", },),)
      .toEqual({ alt_text: "d", license: "MIT", attribution: "me", visibility: "private", },);

    expect(draftFromAsset({},),)
      .toEqual({ alt_text: "", license: "", attribution: "", visibility: "public", },);
  });

  test("resetPreviewExtras seeds the draft and carried review state; null clears", () => {
    const target = makeHost({ reviewState: "flagged", canReview: true, links: [], },);
    resetPreviewExtras(target, { alt_text: "new", review_state: "approved", },);
    expect(target.metaDraft.alt_text,).toBe("new",);
    expect(target.reviewState,).toBe("approved",);
    expect(target.canReview,).toBe(false,);
    expect(target.links,).toBeNull();

    resetPreviewExtras(target, null,);
    expect(target.reviewState,).toBeNull();
    expect(target.metaDraft.alt_text,).toBe("new",);
  });

  test("loadPreviewExtras fills links and review state for the open asset", async () => {
    const rows = [{ entity_type: "character", entity_id: "c1", label: "Hero", },];
    handler = (url,) => url.endsWith("/links",) ? jsonResponse(rows,) : jsonResponse({ state: "flagged", },);

    const target = makeHost();
    await loadPreviewExtras(target, { id: "a1", },);

    expect(target.links,).toEqual(rows,);
    expect(target.linksError,).toBeNull();
    expect(target.reviewState,).toBe("flagged",);
    expect(target.canReview,).toBe(true,);
  });

  test("loadPreviewExtras surfaces a links failure as linksError", async () => {
    handler = () => {
      throw new Error("boom",);
    };

    const target = makeHost();

    await loadPreviewExtras(target, { id: "a1", },);

    expect(target.linksError,).toBe("gallery.linksFailed",);
    expect(target.links,).toBeNull();
  });

  test("invalidatePreviewExtras drops a stale in-flight load before the review write", async () => {
    const linksReply = Promise.withResolvers<Response>();
    const seen: string[] = [];
    handler = (url,) => {
      seen.push(url,);
      return url.endsWith("/links",) ? linksReply.promise : jsonResponse({ state: "approved", },);
    };

    const target = makeHost();
    const loading = loadPreviewExtras(target, { id: "a1", },);
    invalidatePreviewExtras();
    linksReply.resolve(jsonResponse([],),);
    await loading;

    expect(target.reviewState,).toBeNull();
    expect(seen.some((url,) => url.endsWith("/review",)),).toBe(false,);
  });

  test("saveHostMetadata patches, syncs the asset, and clears metaSaving", async () => {
    let seenUrl = "";
    let seenBody = "";
    handler = (url, options,) => {
      seenUrl = url;
      seenBody = String(options?.body ?? "",);
      return jsonResponse({ ok: true, },);
    };

    const target = makeHost({
      metaDraft: { alt_text: "edited", license: "CC0", attribution: "you", visibility: "private", },
    },);

    await saveHostMetadata(target,);

    expect(seenUrl,).toBe("/api/v1/assets/a1",);
    expect(JSON.parse(seenBody,),).toEqual({
      alt_text: "edited",
      license: "CC0",
      attribution: "you",
      visibility: "private",
    },);

    expect(target.asset?.alt_text,).toBe("edited",);
    expect(target.asset?.visibility,).toBe("private",);
    expect(target.metaSaving,).toBe(false,);
    expect(toasts,).toEqual(["success:gallery.metadataSaved",],);
  });

  test("saveHostMetadata toasts failure and refuses re-entry while saving", async () => {
    handler = () => {
      throw new Error("boom",);
    };

    const target = makeHost();
    await saveHostMetadata(target,);
    expect(target.metaSaving,).toBe(false,);
    expect(toasts,).toEqual(["error:gallery.metadataSaveFailed",],);

    let calls = 0;
    handler = () => {
      calls++;
      return jsonResponse({ ok: true, },);
    };

    const busy = makeHost({ metaSaving: true, },);
    await saveHostMetadata(busy,);
    expect(calls,).toBe(0,);
  });

  test("cancelHostMetadata restores the draft from the open asset", () => {
    const target = makeHost({
      metaDraft: { alt_text: "typed", license: "", attribution: "", visibility: "public", },
    },);

    cancelHostMetadata(target,);
    expect(target.metaDraft,).toEqual({
      alt_text: "orig",
      license: "MIT",
      attribution: "me",
      visibility: "shared",
    },);
  });

  test("unlinkHostLink deletes and drops only the target link; failure keeps the list", async () => {
    const links: AssetLinkLike[] = [
      { entity_type: "character", entity_id: "c1", label: "Hero", },
      { entity_type: "scene", entity_id: "s1", label: null, },
    ];

    let seenUrl = "";
    handler = (url,) => {
      seenUrl = url;
      return new Response(null, { status: 204, },);
    };

    const target = makeHost({ links: [...links,], },);
    await unlinkHostLink(target, "c1",);

    expect(seenUrl,).toBe("/api/v1/assets/a1/links/c1",);
    expect(target.links,).toEqual([{ entity_type: "scene", entity_id: "s1", label: null, },],);

    handler = () => {
      throw new Error("boom",);
    };

    await unlinkHostLink(target, "s1",);
    expect(target.links,).toEqual([{ entity_type: "scene", entity_id: "s1", label: null, },],);
    expect(toasts.at(-1,),).toBe("error:gallery.linkUnlinkFailed",);
  });

  test("reviewHostAction applies flag state without reviewer rights, approve grants them", async () => {
    handler = (url,) =>
      url.endsWith("/flag",)
        ? jsonResponse({ state: "flagged", },)
        : jsonResponse({ state: "approved", },);

    const target = makeHost();
    await reviewHostAction(target, "flag",);
    expect(target.reviewState,).toBe("flagged",);
    expect(target.canReview,).toBe(false,);

    await reviewHostAction(target, "approve",);
    expect(target.reviewState,).toBe("approved",);
    expect(target.canReview,).toBe(true,);
  });

  test("reviewHostAction toasts on failure and ignores a stale asset", async () => {
    handler = () => {
      throw new Error("boom",);
    };

    const target = makeHost();
    await reviewHostAction(target, "flag",);
    expect(toasts,).toEqual(["error:gallery.reviewActionFailed",],);
    expect(target.reviewState,).toBeNull();

    handler = () => jsonResponse({ state: "rejected", },);
    const stale = makeHost();
    const pending = reviewHostAction(stale, "reject",);
    stale.asset = { id: "other", };
    await pending;
    expect(stale.reviewState,).toBeNull();
    expect(stale.canReview,).toBe(false,);
  });
},);
