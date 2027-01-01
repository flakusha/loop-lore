// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for asset-preview-extras: request shapes for the metadata PATCH,
 * links, and review routes, plus the legacy #preview-modal globals.
 */
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";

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
  cancelPreviewMetadata,
  currentUserCanReview,
  deleteAssetLink,
  fetchAssetLinks,
  fetchReviewState,
  initLegacyPreviewExtras,
  patchAssetMetadata,
  reviewPreviewAction,
  savePreviewMetadata,
  submitReviewAction,
  unlinkPreviewLink,
} = await import("./asset-preview-extras");

function jsonResponse(body: unknown, status = 200,): Response {
  return new Response(JSON.stringify(body,), { status, },);
}

interface FakeEl {
  textContent: string;
  className: string;
  type: string;
  style: { display: string };
  value: string;
  children: FakeEl[];
  click: (() => void) | null;
  append(...kids: FakeEl[]): void;
  addEventListener(event: string, fn: () => void,): void;
}

function fakeEl(): FakeEl {
  return {
    textContent: "",
    className: "",
    type: "",
    style: { display: "", },
    value: "",
    children: [],
    click: null,
    append(...kids) {
      this.children.push(...kids,);
    },
    addEventListener(_event, fn,) {
      this.click = fn;
    },
  };
}

const host = globalThis as unknown as Record<string, unknown>;
const originals: Record<string, unknown> = {
  document: host.document,
  Alpine: host.Alpine,
  showToast: host.showToast,
  t: host.t,
  MutationObserver: host.MutationObserver,
  __previewAsset: host.__previewAsset,
};

let toasts: string[];
let fields: Map<string, FakeEl>;
let badge: FakeEl;
let linksList: FakeEl;
let adminButtons: FakeEl[];
let docBody: FakeEl;
let observerCallback:
  | ((mutations: { target: FakeEl & { id: string; classList: { contains: (c: string,) => boolean } } }[],) => void)
  | null;

let observerTarget: unknown;

function setRole(role: string | undefined,): void {
  host.Alpine = role === undefined ? undefined : { store: () => ({ userRole: role, }), };
}

beforeEach(() => {
  toasts = [];
  handler = null;
  fields = new Map();
  badge = fakeEl();
  linksList = fakeEl();
  adminButtons = [fakeEl(), fakeEl(),];
  docBody = fakeEl();
  observerCallback = null;
  observerTarget = null;

  host.document = {
    body: docBody,
    documentElement: fakeEl(),
    getElementById: (id: string,) => fields.get(id,) ?? null,
    querySelector: (selector: string,) => {
      if (selector.includes("review-state",)) { return badge; }
      if (selector.includes("preview-links",)) { return linksList; }
      return null;
    },
    querySelectorAll: () => adminButtons,
    createElement: () => fakeEl(),
  };

  host.MutationObserver = class {
    constructor(callback: NonNullable<typeof observerCallback>,) {
      observerCallback = callback;
    }
    observe(target: unknown,) {
      observerTarget = target;
    }
  };

  host.showToast = (type: string, message: string,) => {
    toasts.push(`${type}:${message}`,);
  };

  host.t = (key: string,) => key;
  host.__previewAsset = null;
  setRole(undefined,);
},);

afterEach(() => {
  for (const [key, value,] of Object.entries(originals,)) { host[key] = value; }
},);

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) { await new Promise((resolve,) => setTimeout(resolve, 0,)); }
}

describeOrSkip("asset-preview-extras transport", () => {
  test("patchAssetMetadata sends PATCH with the draft as JSON body", async () => {
    let seenUrl = "";
    let seenOptions: RequestInit | undefined;
    handler = (url, options,) => {
      seenUrl = url;
      seenOptions = options;
      return jsonResponse({ ok: true, },);
    };

    await patchAssetMetadata("a/1", { alt_text: "desc", license: "MIT", attribution: "me", visibility: "shared", },);

    expect(seenUrl,).toBe("/api/v1/assets/a%2F1",);
    expect(seenOptions?.method,).toBe("PATCH",);
    expect(JSON.parse(String(seenOptions?.body,),),).toEqual({
      alt_text: "desc",
      license: "MIT",
      attribution: "me",
      visibility: "shared",
    },);
  });

  test("fetchAssetLinks returns rows and rejects malformed JSON", async () => {
    const rows = [{ entity_type: "character", entity_id: "c1", label: "Hero", },];
    handler = () => jsonResponse(rows,);
    expect(await fetchAssetLinks("a1",),).toEqual(rows,);

    handler = () => new Response("not json", { status: 200, },);
    await expect(fetchAssetLinks("a1",),).rejects.toThrow("Malformed JSON response",);
  });

  test("deleteAssetLink sends DELETE to the encoded link url", async () => {
    let seenUrl = "";
    let seenOptions: RequestInit | undefined;
    handler = (url, options,) => {
      seenUrl = url;
      seenOptions = options;
      return new Response(null, { status: 204, },);
    };

    await deleteAssetLink("a1", "ent/1",);

    expect(seenUrl,).toBe("/api/v1/assets/a1/links/ent%2F1",);
    expect(seenOptions?.method,).toBe("DELETE",);
  });

  test("submitReviewAction returns the new state, null on malformed body", async () => {
    let seenUrl = "";
    let seenOptions: RequestInit | undefined;
    handler = (url, options,) => {
      seenUrl = url;
      seenOptions = options;
      return jsonResponse({ state: "approved", },);
    };

    await expect(submitReviewAction("a1", "approve",),).resolves.toBe("approved",);
    expect(seenUrl,).toBe("/api/v1/assets/a1/review/approve",);
    expect(seenOptions?.method,).toBe("POST",);
    expect(seenOptions?.body,).toBe("{}",);

    handler = () => jsonResponse({},);
    await expect(submitReviewAction("a1", "flag",),).resolves.toBeNull();
  });

  test("fetchReviewState maps 200 to state+reviewer and 403 to role fallback", async () => {
    handler = () => jsonResponse({ state: "flagged", },);
    await expect(fetchReviewState("a1",),).resolves.toEqual({ state: "flagged", canReview: true, },);

    handler = () => jsonResponse({ error: "forbidden", }, 403,);
    setRole("user",);
    await expect(fetchReviewState("a1",),).resolves.toEqual({ state: null, canReview: false, },);
    setRole("admin",);
    await expect(fetchReviewState("a1",),).resolves.toEqual({ state: null, canReview: true, },);
  });

  test("currentUserCanReview follows the ui-store role permission", () => {
    setRole("admin",);
    expect(currentUserCanReview(),).toBe(true,);
    setRole("user",);
    expect(currentUserCanReview(),).toBe(false,);
    setRole(undefined,);
    expect(currentUserCanReview(),).toBe(false,);
  });
},);

describeOrSkip("asset-preview-extras legacy globals", () => {
  function field(id: string, value = "",): FakeEl {
    const el = fakeEl();
    el.value = value;
    fields.set(id, el,);
    return el;
  }

  test("savePreviewMetadata patches from the inputs and syncs the asset", async () => {
    field("pm-alt-text", "inputs desc",);
    field("pm-license", "MIT",);
    field("pm-attribution", "me",);
    field("pm-visibility", "private",);
    const asset = { id: "a1", alt_text: "old", license: "", attribution: "", visibility: "public", };
    host.__previewAsset = asset;
    let seenBody = "";
    handler = (_url, options,) => {
      seenBody = String(options?.body ?? "",);
      return jsonResponse({ ok: true, },);
    };

    await savePreviewMetadata();

    expect(JSON.parse(seenBody,),).toEqual({
      alt_text: "inputs desc",
      license: "MIT",
      attribution: "me",
      visibility: "private",
    },);

    expect(asset.alt_text,).toBe("inputs desc",);
    expect(asset.visibility,).toBe("private",);
    expect(toasts,).toEqual(["success:gallery.metadataSaved",],);
  });

  test("cancelPreviewMetadata restores the inputs from the open asset", async () => {
    field("pm-alt-text", "typed",);
    field("pm-license", "typed",);
    field("pm-attribution", "typed",);
    field("pm-visibility", "shared",);
    host.__previewAsset = { id: "a1", alt_text: "stored", license: "CC0", attribution: "you", visibility: "public", };
    handler = (url,) => url.endsWith("/links",) ? jsonResponse([],) : jsonResponse({ state: "none", },);

    cancelPreviewMetadata();
    await flush();

    expect(fields.get("pm-alt-text",)?.value,).toBe("stored",);
    expect(fields.get("pm-license",)?.value,).toBe("CC0",);
    expect(fields.get("pm-attribution",)?.value,).toBe("you",);
    expect(fields.get("pm-visibility",)?.value,).toBe("public",);
  });

  test("unlinkPreviewLink deletes then reloads the link list", async () => {
    host.__previewAsset = { id: "a1", };
    const seen: string[] = [];
    let linksReply = [{ entity_type: "character", entity_id: "c1", label: "Hero", },];
    handler = (url,) => {
      seen.push(url,);
      return url.endsWith("/links",) ? jsonResponse(linksReply,) : new Response(null, { status: 204, },);
    };

    await unlinkPreviewLink("c1",);

    expect(seen[0],).toBe("/api/v1/assets/a1/links/c1",);
    expect(seen[1],).toBe("/api/v1/assets/a1/links",);
    expect(linksList.children,).toHaveLength(1,);
    expect(linksList.children[0]?.textContent,).toContain("Hero",);
    // The rendered unlink button loops back through the same global.
    linksReply = [];
    const button = linksList.children[0]?.children[0];
    button?.click?.();
    await flush();
    expect(seen.at(-1,),).toBe("/api/v1/assets/a1/links",);
  });

  test("reviewPreviewAction updates badge and admin visibility on success, toasts on failure", async () => {
    host.__previewAsset = { id: "a1", };
    handler = () => jsonResponse({ state: "flagged", },);

    await reviewPreviewAction("flag",);

    expect(badge.textContent,).toBe("flagged",);
    expect(badge.style.display,).toBe("",);
    expect(adminButtons[0]?.style.display,).toBe("none",);

    await reviewPreviewAction("approve",);
    expect(adminButtons[0]?.style.display,).toBe("",);

    handler = () => {
      throw new Error("boom",);
    };

    await reviewPreviewAction("reject",);
    expect(toasts.at(-1,),).toBe("error:gallery.reviewActionFailed",);
  });

  test("initLegacyPreviewExtras observes the document and populates on open", async () => {
    initLegacyPreviewExtras();
    expect(observerCallback,).not.toBeNull();
    expect(observerTarget,).toBe(docBody,);

    host.__previewAsset = { id: "a1", alt_text: "stored", };
    field("pm-alt-text",);
    handler = (url,) =>
      url.endsWith("/links",)
        ? jsonResponse([{ entity_type: "scene", entity_id: "s1", label: null, },],)
        : jsonResponse({ state: "approved", },);

    const target = Object.assign(fakeEl(), {
      id: "preview-modal",
      classList: { contains: (name: string,) => name === "open", },
    },);

    observerCallback?.([{ target, },],);
    await flush();

    expect(fields.get("pm-alt-text",)?.value,).toBe("stored",);
    expect(badge.textContent,).toBe("approved",);
    expect(linksList.children[0]?.textContent,).toContain("scene: s1",);
  });
},);
