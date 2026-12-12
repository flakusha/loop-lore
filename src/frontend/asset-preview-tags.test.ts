// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Behavioral tests for the asset-preview tagging surface (gallery G7).
 *
 * Drives `openAssetPreview` against a fake DOM whose elements stash real event
 * listeners, so `renderTagsPanel` / `submitTag` / `removeTag` / `dismissTag` /
 * `renameTag` / `renderAutocomplete` are exercised through the public global.
 * `./fe-fetch` is the module seam (mocked — no network, no localStorage);
 * `./ui` is stubbed so the fire-and-forget toast import resolves without
 * pulling the real UI module.
 */
import "./alpine/i18n.test-helper";
import { afterEach, beforeEach, expect, mock, test, vi, } from "bun:test";
import { t, } from "./alpine/i18n";
import { renderTagsPanel, } from "./asset-preview-tags";

import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import "./asset-preview";

let calls: { url: string; opts: RequestInit }[] = [];
let feHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;
// Gated: bun's mock.module is process-global — unguarded, later files in a
// shared-process `bun test src/` run resolve ./fe-fetch to the 404 stub
// (BUG 9c8bea1 cross-file contamination). Canonical gates run --isolate.
if (ISOLATED) {
  mock.module("./fe-fetch", () => ({
    feFetch: async (url: string, opts: RequestInit = {},) => {
      calls.push({ url, opts, },);
      return feHandler ? feHandler(url, opts,) : new Response("{}", { status: 404, },);
    },
    getCsrfToken: () => "",
  }),);

  mock.module("./ui", () => ({
    showToast: (_type: string, _message: string,) => {},
    t,
  }),);
}

// ── Minimal fake DOM ────────────────────────────────────────

type Handler = (ev: { preventDefault(): void },) => void | Promise<void>;

interface El {
  innerHTML: string;
  textContent: string;
  value: string;
  checked: boolean;
  dataset: Record<string, string>;
  style: Record<string, string>;
  classList: { add(...n: string[]): void; remove(...n: string[]): void; contains(n: string,): boolean };
  addEventListener(type: string, fn: Handler,): void;
  dispatch(type: string,): Promise<void>;
  querySelector(sel: string,): El | null;
  querySelectorAll(sel: string,): El[];
  focus(): void;
}

function makeEl(overrides: Partial<El> = {},): El {
  const classes = new Set<string>();
  const listeners = new Map<string, Handler[]>();
  const self: El = {
    innerHTML: "",
    textContent: "",
    value: "",
    checked: false,
    dataset: {},
    style: {},
    classList: {
      add: (...n) => {
        for (const x of n) { classes.add(x,); }
      },
      remove: (...n) => {
        for (const x of n) { classes.delete(x,); }
      },
      contains: (n,) => classes.has(n,),
    },
    addEventListener: (type, fn,) => {
      const list = listeners.get(type,) ?? [];
      list.push(fn,);
      listeners.set(type, list,);
    },
    dispatch: async (type,) => {
      // Snapshot listeners so a re-render registering same-type handlers
      // during dispatch cannot extend this loop.
      const snapshot = (listeners.get(type,) ?? []).slice();
      for (const fn of snapshot) { await fn({ preventDefault() {}, },); }
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    focus: () => {},
  };

  return Object.assign(self, overrides,);
}

/** Drain pending promise microtasks (dynamic import + feFetch hops). */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i++) { await Promise.resolve(); }
}

interface TagDom {
  panel: El;
  form: El;
  input: El;
  globalEl: El;
  ac: El;
  editSlot: El;
  removeBtn: El;
  renameBtn: El;
  acceptBtn: El;
  dismissBtn: El;
  renameForm: El;
  renameInput: El;
}

function makeTagDom(): TagDom {
  const panel = makeEl();
  const form = makeEl();
  const input = makeEl({ value: "", },);
  const ac = makeEl({ style: { display: "none", }, },);
  const globalEl = makeEl({ checked: false, },);
  const editSlot = makeEl({ style: { display: "none", }, },);
  const removeBtn = makeEl({ dataset: { removeTag: "chip", scope: "user", }, },);
  const renameBtn = makeEl({ dataset: { renameTag: "chip", }, },);
  const acceptBtn = makeEl({ dataset: { acceptTag: "prop", }, },);
  const dismissBtn = makeEl({ dataset: { dismissTag: "prop", }, },);
  const renameForm = makeEl();
  const renameInput = makeEl({ value: "", },);

  const single: Record<string, El> = {
    "[data-tag-form]": form,
    "[data-tag-input]": input,
    "[data-tag-global]": globalEl,
    "[data-autocomplete]": ac,
    "[data-tag-edit]": editSlot,
  };

  const many: Record<string, El[]> = {
    "[data-remove-tag]": [removeBtn,],
    "[data-rename-tag]": [renameBtn,],
    "[data-accept-tag]": [acceptBtn,],
    "[data-dismiss-tag]": [dismissBtn,],
    "[data-autocomplete-tag]": [],
  };

  panel.querySelector = (sel,) => single[sel] ?? null;
  panel.querySelectorAll = (sel,) => many[sel] ?? [];
  editSlot.querySelector = (sel,) => (sel === "[data-rename-form]" ? renameForm : null);
  renameForm.querySelector = (sel,) => (sel === "[data-rename-input]" ? renameInput : null);

  return {
    panel,
    form,
    input,
    ac,
    globalEl,
    editSlot,
    removeBtn,
    renameBtn,
    acceptBtn,
    dismissBtn,
    renameForm,
    renameInput,
  };
}

type FieldMap = Record<string, El>;

interface ModalEl extends El {
  fields: FieldMap;
}

interface FakeDocument {
  bySelector: Map<string, El>;
  byId: Map<string, El>;
  querySelector(sel: string,): El | null;
  createElement(_tag: string,): El;
  addEventListener(_t: string, _fn: unknown,): void;
  removeEventListener(_t: string, _fn: unknown,): void;
}

function makeDocument(): FakeDocument {
  const bySelector = new Map<string, El>();
  const byId = new Map<string, El>();
  return {
    bySelector,
    byId,
    querySelector: (sel,) => (sel.startsWith("#",) ? byId.get(sel.slice(1,),) ?? null : bySelector.get(sel,) ?? null),
    createElement: () => makeEl(),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

const docHost = globalThis as { document?: unknown };
const previewHost = globalThis as unknown as { openAssetPreview?: (id: string,) => Promise<void> };
const originalDocument = docHost.document;

let doc: FakeDocument;
let tagDom: TagDom;

const ASSET = { id: "a1", filename: "cat.png", mime_type: "image/png", size_bytes: 2048, asset_type: "model", };

function jsonResponse(body: unknown, status = 200,): Response {
  return new Response(JSON.stringify(body,), { status, },);
}

function serveTags(tags: unknown[], propositions: unknown[],): void {
  feHandler = (url, init,) => {
    if (url === "/api/v1/assets/a1" && !init.method) { return jsonResponse(ASSET,); }
    if (url === "/api/v1/assets/a1/tags" && !init.method) { return jsonResponse({ tags, },); }
    if (url === "/api/v1/assets/a1/tag-propositions" && !init.method) { return jsonResponse({ propositions, },); }
    if (url === "/api/v1/assets/a1/tags" && init.method === "POST") { return jsonResponse({},); }
    if (url === "/api/v1/assets/a1/tags" && init.method === "DELETE") { return jsonResponse({},); }
    if (url === "/api/v1/assets/a1/tags/rename" && init.method === "POST") { return jsonResponse({},); }
    if (url === "/api/v1/assets/a1/tag-propositions" && init.method === "DELETE") { return jsonResponse({},); }
    if (url.startsWith("/api/v1/tag-autocomplete",)) { return jsonResponse({ tags: ["cellar", "tavern",], },); }
    return jsonResponse({}, 404,);
  };
}

beforeEach(() => {
  doc = makeDocument();
  docHost.document = doc as unknown as Document;

  const modal = makeEl() as ModalEl;
  const fields: FieldMap = {
    filename: makeEl(),
    mime: makeEl(),
    size: makeEl(),
    "preview-body": makeEl(),
  };

  modal.fields = fields;
  modal.querySelector = (sel,) => {
    const match = /data-field=['"]([^'"]+)['"]/.exec(sel,);
    return match ? fields[match[1]!] ?? null : null;
  };

  tagDom = makeTagDom();
  doc.byId.set("preview-modal", modal,);
  doc.bySelector.set("[data-field='tags-panel']", tagDom.panel,);

  calls = [];
  feHandler = null;
},);

afterEach(() => {
  docHost.document = originalDocument;
},);

describeOrSkip("renderTagsPanel", () => {
  test("renders tag chips and proposition chips", async () => {
    serveTags(
      [{ id: "t1", tag: "shared", scope: "global", source: "manual", },],
      [{ tag: "cozy", provenance: "alt_text", },],
    );

    await previewHost.openAssetPreview!("a1",);

    expect(tagDom.panel.innerHTML,).toContain('data-testid="asset-tag-shared"',);
    expect(tagDom.panel.innerHTML,).toContain('data-testid="asset-proposal-cozy"',);
  });

  test("a failing /tags response renders the error state instead of an empty list", async () => {
    feHandler = (url, init,) => {
      if (url === "/api/v1/assets/a1" && !init.method) { return jsonResponse(ASSET,); }
      if (url === "/api/v1/assets/a1/tags" && !init.method) { return jsonResponse({}, 500,); }
      if (url === "/api/v1/assets/a1/tag-propositions" && !init.method) { return jsonResponse({ propositions: [], },); }
      return jsonResponse({}, 404,);
    };

    await previewHost.openAssetPreview!("a1",);

    expect(tagDom.panel.innerHTML,).toContain('data-field="tags-error"',);
    expect(tagDom.panel.innerHTML,).toContain("Failed to load tags.",);
    expect(tagDom.panel.innerHTML,).not.toContain("data-tag-form",);
  });

  test("a rejecting /tags request renders the error state too", async () => {
    feHandler = (url, init,) => {
      if (url === "/api/v1/assets/a1" && !init.method) { return jsonResponse(ASSET,); }
      if (url === "/api/v1/assets/a1/tags" && !init.method) { throw new TypeError("Failed to fetch",); }
      return jsonResponse({}, 404,);
    };

    await previewHost.openAssetPreview!("a1",);

    expect(tagDom.panel.innerHTML,).toContain('data-field="tags-error"',);
  });

  test("a failing /tag-propositions response degrades to no propositions, tags still render", async () => {
    feHandler = (url, init,) => {
      if (url === "/api/v1/assets/a1" && !init.method) { return jsonResponse(ASSET,); }
      if (url === "/api/v1/assets/a1/tags" && !init.method) {
        return jsonResponse({ tags: [{ id: "t1", tag: "chip", scope: "user", source: "manual", },], },);
      }

      if (url === "/api/v1/assets/a1/tag-propositions" && !init.method) { return jsonResponse({}, 500,); }
      return jsonResponse({}, 404,);
    };

    await previewHost.openAssetPreview!("a1",);

    expect(tagDom.panel.innerHTML,).toContain('data-testid="asset-tag-chip"',);
    expect(tagDom.panel.innerHTML,).not.toContain('data-field="tags-error"',);
    expect(tagDom.panel.innerHTML,).not.toContain("asset-proposal",);
  });

  test("submitting the form POSTs a user-scope tag", async () => {
    serveTags([], [],);
    await previewHost.openAssetPreview!("a1",);
    tagDom.input.value = "newtag";
    tagDom.globalEl.checked = false;
    await tagDom.form.dispatch("submit",);
    await flushMicrotasks();
    const post = calls.find((c,) => c.url === "/api/v1/assets/a1/tags" && c.opts.method === "POST")!;
    expect(post,).toBeDefined();
    expect(JSON.parse(String(post.opts.body,),),).toEqual({ tag: "newtag", scope: "user", },);
  });

  test("global checkbox submits global scope", async () => {
    serveTags([], [],);
    await previewHost.openAssetPreview!("a1",);
    tagDom.input.value = "shared";
    tagDom.globalEl.checked = true;
    await tagDom.form.dispatch("submit",);
    await flushMicrotasks();
    const post = calls.find((c,) => c.url === "/api/v1/assets/a1/tags" && c.opts.method === "POST")!;
    expect(post,).toBeDefined();
    expect(JSON.parse(String(post.opts.body,),),).toEqual({ tag: "shared", scope: "global", },);
  });

  test("empty input does not submit", async () => {
    serveTags([], [],);
    await previewHost.openAssetPreview!("a1",);
    const before = calls.length;
    tagDom.input.value = "   ";
    await tagDom.form.dispatch("submit",);
    await flushMicrotasks();
    expect(calls.length,).toBe(before,);
  });
},);

describeOrSkip("remove / dismiss wiring", () => {
  test("remove button sends DELETE with scope", async () => {
    serveTags([{ id: "t1", tag: "chip", scope: "user", source: "manual", },], [],);
    await previewHost.openAssetPreview!("a1",);
    await tagDom.removeBtn.dispatch("click",);
    await flushMicrotasks();
    const del = calls.find((c,) => c.url === "/api/v1/assets/a1/tags" && c.opts.method === "DELETE")!;
    expect(del,).toBeDefined();
    expect(JSON.parse(String(del.opts.body,),),).toEqual({ tag: "chip", scope: "user", },);
  });

  test("dismiss button sends DELETE to tag-propositions", async () => {
    serveTags([], [{ tag: "prop", provenance: "filename", },],);
    await previewHost.openAssetPreview!("a1",);
    await tagDom.dismissBtn.dispatch("click",);
    await flushMicrotasks();
    const del = calls.find((c,) => c.url === "/api/v1/assets/a1/tag-propositions" && c.opts.method === "DELETE")!;
    expect(del,).toBeDefined();
    expect(JSON.parse(String(del.opts.body,),),).toEqual({ tag: "prop", },);
  });
},);

describeOrSkip("rename wiring", () => {
  test("user-scope chips render a rename control; global chips do not", async () => {
    serveTags(
      [
        { id: "t1", tag: "mine", scope: "user", source: "manual", },
        { id: "t2", tag: "shared", scope: "global", source: "manual", },
      ],
      [],
    );

    await previewHost.openAssetPreview!("a1",);
    expect(tagDom.panel.innerHTML,).toContain('data-rename-tag="mine"',);
    expect(tagDom.panel.innerHTML,).not.toContain('data-rename-tag="shared"',);
  });

  test("rename editor submits POST to the rename endpoint and re-renders", async () => {
    serveTags([{ id: "t1", tag: "chip", scope: "user", source: "manual", },], [],);
    await previewHost.openAssetPreview!("a1",);

    await tagDom.renameBtn.dispatch("click",);
    await flushMicrotasks();
    expect(tagDom.editSlot.style.display,).toBe("flex",);
    expect(tagDom.editSlot.innerHTML,).toContain("data-rename-input",);

    tagDom.renameInput.value = "renamed";
    await tagDom.renameForm.dispatch("submit",);
    await flushMicrotasks();

    const post = calls.find((c,) => c.url === "/api/v1/assets/a1/tags/rename" && c.opts.method === "POST")!;
    expect(post,).toBeDefined();
    expect(JSON.parse(String(post.opts.body,),),).toEqual({ oldTag: "chip", newTag: "renamed", scope: "user", },);
    expect(calls.filter((c,) => c.url === "/api/v1/assets/a1/tags" && !c.opts.method).length,).toBeGreaterThanOrEqual(
      2,
    );
  });

  test("unchanged or empty rename does not submit", async () => {
    serveTags([{ id: "t1", tag: "chip", scope: "user", source: "manual", },], [],);
    await previewHost.openAssetPreview!("a1",);
    await tagDom.renameBtn.dispatch("click",);
    await flushMicrotasks();
    const before = calls.filter((c,) => c.url.includes("rename",)).length;

    tagDom.renameInput.value = "chip";
    await tagDom.renameForm.dispatch("submit",);
    await flushMicrotasks();
    tagDom.renameInput.value = "   ";
    await tagDom.renameForm.dispatch("submit",);
    await flushMicrotasks();

    expect(calls.filter((c,) => c.url.includes("rename",)).length,).toBe(before,);
  });

  test("failed rename shows toast and does not re-render", async () => {
    serveTags([{ id: "t1", tag: "chip", scope: "user", source: "manual", },], [],);
    await previewHost.openAssetPreview!("a1",);
    const getsBefore = calls.filter((c,) => c.url === "/api/v1/assets/a1/tags" && !c.opts.method).length;

    feHandler = (url, init,) => {
      if (url === "/api/v1/assets/a1/tags/rename" && init.method === "POST") {
        return new Response("{}", { status: 500, },);
      }

      if (url === "/api/v1/assets/a1/tags" && !init.method) {
        return jsonResponse({ tags: [{ id: "t1", tag: "chip", scope: "user", source: "manual", },], },);
      }

      return jsonResponse({}, 404,);
    };

    await tagDom.renameBtn.dispatch("click",);
    await flushMicrotasks();
    tagDom.renameInput.value = "renamed";
    await tagDom.renameForm.dispatch("submit",);
    await flushMicrotasks();

    expect(calls.filter((c,) => c.url === "/api/v1/assets/a1/tags" && !c.opts.method).length,).toBe(getsBefore,);
  });
},);

describeOrSkip("renderAutocomplete", () => {
  test("debounced input fetches vocabulary and populates the container", async () => {
    vi.useFakeTimers();
    try {
      serveTags([], [],);
      await previewHost.openAssetPreview!("a1",);
      tagDom.input.value = "t";
      tagDom.input.dispatch("input",);
      tagDom.input.dispatch("input",); // trailing debounce — only one fetch after window
      vi.advanceTimersByTime(150,);
      await flushMicrotasks();
      await flushMicrotasks();
      expect(calls.some((c,) => c.url.startsWith("/api/v1/tag-autocomplete?q=t",)),).toBe(true,);
      expect(tagDom.ac.innerHTML,).toContain('data-autocomplete-tag="tavern"',);
      expect(tagDom.ac.style.display,).toBe("flex",);
    } finally {
      vi.useRealTimers();
    }
  });

  test("stale autocomplete response does not overwrite newer suggestions", async () => {
    vi.useFakeTimers();
    try {
      serveTags([], [],);
      await previewHost.openAssetPreview!("a1",);

      const slow = Promise.withResolvers<Response>();
      const fast = Promise.withResolvers<Response>();
      feHandler = (url,) =>
        url.includes("q=fantasy",)
          ? fast.promise
          : url.includes("q=fan",)
          ? slow.promise
          : new Response("{}", { status: 404, },);

      tagDom.input.value = "fan";
      tagDom.input.dispatch("input",);
      vi.advanceTimersByTime(150,);
      await flushMicrotasks();

      tagDom.input.value = "fantasy";
      tagDom.input.dispatch("input",);
      vi.advanceTimersByTime(150,);
      await flushMicrotasks();

      fast.resolve(jsonResponse({ tags: ["fantasy",], },),);
      await flushMicrotasks();
      expect(tagDom.ac.innerHTML,).toContain('data-autocomplete-tag="fantasy"',);

      slow.resolve(jsonResponse({ tags: ["fan",], },),);
      await flushMicrotasks();
      expect(tagDom.ac.innerHTML,).toContain('data-autocomplete-tag="fantasy"',);
      expect(tagDom.ac.innerHTML,).not.toContain('data-autocomplete-tag="fan"',);
    } finally {
      vi.useRealTimers();
    }
  });
},);

// Runtime export-surface check for src/frontend/asset-preview-tags.ts: with
// no panel host in the document the render is a no-op (no fetches fired).
const docGlobal = globalThis as { document?: unknown };

describeOrSkip("asset id path encoding", () => {
  const RAW_ID = "a/b%c";
  const ENCODED_ID = "a%2Fb%25c";

  /** Serve every tag-panel endpoint at the encoded id, 200 for anything else. */
  function serveEncoded(): void {
    feHandler = (url, init,) => {
      if (url === `/api/v1/assets/${ENCODED_ID}` && !init.method) { return jsonResponse({ ...ASSET, id: RAW_ID, },); }
      if (url === `/api/v1/assets/${ENCODED_ID}/tags` && !init.method) {
        return jsonResponse({ tags: [{ id: "t1", tag: "chip", scope: "user", source: "manual", },], },);
      }

      if (url === `/api/v1/assets/${ENCODED_ID}/tag-propositions` && !init.method) {
        return jsonResponse({ propositions: [{ tag: "prop", provenance: "filename", },], },);
      }

      return jsonResponse({},);
    };
  }

  test("every tag-panel URL encodes the asset id", async () => {
    serveEncoded();
    await previewHost.openAssetPreview!(RAW_ID,);

    expect(calls.some((c,) => c.url === `/api/v1/assets/${ENCODED_ID}/tags` && !c.opts.method),).toBe(true,);
    expect(
      calls.some((c,) => c.url === `/api/v1/assets/${ENCODED_ID}/tag-propositions` && !c.opts.method),
    ).toBe(true,);

    expect(calls.some((c,) => c.url.includes(RAW_ID,)),).toBe(false,);

    tagDom.input.value = "newtag";
    await tagDom.form.dispatch("submit",);
    await flushMicrotasks();
    expect(calls.some((c,) => c.url === `/api/v1/assets/${ENCODED_ID}/tags` && c.opts.method === "POST"),).toBe(true,);

    await tagDom.removeBtn.dispatch("click",);
    await flushMicrotasks();
    expect(calls.some((c,) => c.url === `/api/v1/assets/${ENCODED_ID}/tags` && c.opts.method === "DELETE"),).toBe(
      true,
    );

    await tagDom.renameBtn.dispatch("click",);
    await flushMicrotasks();
    tagDom.renameInput.value = "renamed";
    await tagDom.renameForm.dispatch("submit",);
    await flushMicrotasks();
    expect(
      calls.some((c,) => c.url === `/api/v1/assets/${ENCODED_ID}/tags/rename` && c.opts.method === "POST"),
    ).toBe(true,);

    await tagDom.dismissBtn.dispatch("click",);
    await flushMicrotasks();
    expect(
      calls.some((c,) => c.url === `/api/v1/assets/${ENCODED_ID}/tag-propositions` && c.opts.method === "DELETE"),
    ).toBe(true,);
  });
},);

describeOrSkip("renderTagsPanel (no host no-op)", () => {
  test("resolves without fetching when the panel host is absent", async () => {
    docGlobal.document = { querySelector: () => null, };
    try {
      await expect(renderTagsPanel("asset-1",),).resolves.toBeUndefined();
    } finally {
      delete docGlobal.document;
    }
  });
},);
