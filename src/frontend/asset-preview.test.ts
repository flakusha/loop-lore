// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Behavioral tests for the global asset preview module: it registers
 * `openAssetPreview` / `copyAssetUrl` / `downloadAsset` / `deleteAssetPreview`
 * on import. Tests drive those globals against a fake DOM and a `./fe-fetch`
 * module stub — Bun permanently binds bare `fetch`, so the module seam is the
 * only available hook.
 */
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";

// Importing the module registers the asset-preview globals as a side effect.
import "./asset-preview";

let calls: { url: string; opts: RequestInit }[] = [];
let feHandler: ((url: string, opts: RequestInit,) => Response) | null = null;
let safeFetchHandler:
  | ((url: string, opts: Record<string, unknown>,) => Promise<{ ok: boolean; data?: unknown; error?: string }>)
  | null = null;

if (ISOLATED) {
  mock.module("./fe-fetch", () => ({
    feFetch: async (url: string, opts: RequestInit = {},) => {
      calls.push({ url, opts, },);
      return feHandler ? feHandler(url, opts,) : new Response("{}", { status: 404, },);
    },
    getCsrfToken: () => "",
  }),);

  mock.module("../utils", () => ({
    safeFetch: async (url: string, opts: Record<string, unknown> = {},) => {
      if (safeFetchHandler) { return safeFetchHandler(url, opts,); }
      return { ok: false as const, error: "no handler", };
    },
    safeResponseJson: async (res: Response,) => {
      try {
        return await res.json();
      } catch {
        return null;
      }
    },
  }),);
}

// ── Minimal fake DOM ────────────────────────────────────────

interface FakeEl {
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  href: string;
  download: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  children: FakeEl[];
  parentNode: FakeEl | null;
  classList: { add(...n: string[]): void; remove(...n: string[]): void; contains(n: string,): boolean };
  setAttribute(name: string, value: string,): void;
  append(...els: FakeEl[]): void;
  remove(): void;
  click(): void;
  focus(): void;
  addEventListener(_t: string, _fn: unknown,): void;
  querySelector(sel: string,): FakeEl | null;
}

function makeEl(): FakeEl {
  const classes = new Set<string>();
  const children: FakeEl[] = [];
  const el: FakeEl = {
    id: "",
    className: "",
    textContent: "",
    innerHTML: "",
    href: "",
    download: "",
    style: {},
    dataset: {},
    children,
    parentNode: null,
    classList: {
      add: (...n) => {
        for (const x of n) { classes.add(x,); }
      },
      remove: (...n) => {
        for (const x of n) { classes.delete(x,); }
      },
      contains: (n,) => classes.has(n,),
    },
    setAttribute: (name, value,) => {
      if (name.startsWith("data-",)) {
        const camel = name.slice(5,).replace(/-([a-z])/g, (_, c: string,) => c.toUpperCase(),);
        el.dataset[camel] = value;
      }
    },
    append: (...added) => {
      for (const c of added) {
        c.parentNode = el;
        children.push(c,);
      }
    },
    remove: () => {
      const p = el.parentNode;
      if (p) { p.children.splice(p.children.indexOf(el,), 1,); }
      el.parentNode = null;
    },
    click: () => {},
    focus: () => {},
    addEventListener: () => {},
    querySelector: (sel,) => findEl(children, sel,),
  };

  return el;
}

/** Depth-first `[data-name='value']` selector match over fake subtrees. */
function findEl(els: FakeEl[], sel: string,): FakeEl | null {
  const m = /^\[data-([a-z-]+)=["']([^"']+)["']\]$/.exec(sel.trim(),);
  if (!m) { return null; }
  const camel = m[1]!.replace(/-([a-z])/g, (_, c: string,) => c.toUpperCase(),);
  for (const el of els) {
    if (el.dataset[camel] === m[2]) { return el; }
    const hit = findEl(el.children, sel,);
    if (hit) { return hit; }
  }

  return null;
}

interface FakeDocument {
  body: FakeEl;
  register(el: FakeEl,): FakeEl;
  querySelector(sel: string,): FakeEl | null;
  createElement(tag: string,): FakeEl;
  addEventListener(t: string, fn: (e: { key: string },) => void,): void;
  removeEventListener(t: string, fn: (e: { key: string },) => void,): void;
  fireKey(key: string,): void;
  activeElement: FakeEl | null;
}

function makeDocument(): FakeDocument {
  const byId = new Map<string, FakeEl>();
  const keyHandlers = new Map<string, Set<(e: { key: string },) => void>>();
  return {
    body: makeEl(),
    activeElement: null,
    register: (el,) => {
      byId.set(el.id, el,);
      return el;
    },
    querySelector: (sel,) => sel.startsWith("#",) ? byId.get(sel.slice(1,),) ?? null : null,
    createElement: () => makeEl(),
    addEventListener: (t, fn,) => {
      let set = keyHandlers.get(t,);
      if (!set) {
        set = new Set();
        keyHandlers.set(t, set,);
      }

      set.add(fn,);
    },
    removeEventListener: (t, fn,) => {
      keyHandlers.get(t,)?.delete(fn,);
    },
    fireKey: (key,) => {
      for (const fn of keyHandlers.get("keydown",) ?? []) { fn({ key, },); }
    },
  };
}

// ── Browser environment stubs (named hosts, saved/restored) ──

const docHost = globalThis as { document?: unknown };
const locationHost = globalThis as { location?: { origin: string } };
const navHost = globalThis as { navigator: { clipboard?: { writeText(text: string,): Promise<void> } } };
const previewHost = globalThis as unknown as {
  __previewAsset?: { id: string; filename?: string } | null;
  openAssetPreview?: (id: string,) => Promise<void>;
  copyAssetUrl?: () => Promise<void>;
  downloadAsset?: () => Promise<void>;
  deleteAssetPreview?: () => Promise<boolean>;
  confirm?: (message: string,) => boolean;
  htmx?: { trigger(el: unknown, evt: string,): void };
};

const originalDocument = docHost.document;
const originalNavigator = navHost.navigator;
const originalHtmx = previewHost.htmx;

let doc: FakeDocument;
let clipboardWrites: string[] = [];
let clipboardFails = false;
let confirmAnswer = true;
let htmxTriggers: string[] = [];

function jsonResponse(body: unknown, status = 200,): Response {
  return new Response(JSON.stringify(body,), { status, },);
}

/** Stub the API the way the server would: asset json + signed URLs + DELETE. */
function serveAsset(asset: Record<string, unknown>,): void {
  feHandler = (url, init,) => {
    if (url === `/api/v1/assets/${asset.id as string}` && !init.method) { return jsonResponse(asset,); }
    if (url === `/api/v1/assets/${asset.id as string}` && init.method === "DELETE") { return jsonResponse({},); }
    if (url.startsWith(`/api/v1/assets/${asset.id as string}/signed-url/`,)) {
      return jsonResponse({ url: `/signed${url.split("signed-url",)[1]}`, },);
    }

    return jsonResponse({}, 404,);
  };
}

beforeEach(() => {
  doc = makeDocument();
  docHost.document = doc as unknown as Document;
  locationHost.location = { origin: "http://localhost:3000", };
  navHost.navigator = {
    clipboard: {
      writeText: async (text,) => {
        if (clipboardFails) { throw new Error("denied",); }
        clipboardWrites.push(text,);
      },
    },
  };

  previewHost.confirm = () => confirmAnswer;
  previewHost.htmx = {
    trigger: (_el, evt,) => {
      htmxTriggers.push(evt,);
    },
  };

  calls = [];
  feHandler = null;
  safeFetchHandler = null;
  htmxTriggers = [];
  clipboardWrites = [];
  clipboardFails = false;
  confirmAnswer = true;
  previewHost.__previewAsset = null;
  doc.register(doc.body,);
  const modal = makeEl();
  modal.id = "preview-modal";
  for (const field of ["filename", "mime", "size", "preview-body",]) {
    const child = makeEl();
    child.setAttribute("data-field", field,);
    modal.append(child,);
  }

  doc.register(modal,); // modal already mounted in #modal-container
  for (const id of ["asset-grid", "toast-container",]) {
    const el = makeEl();
    el.id = id;
    doc.register(el,);
  }
},);

afterEach(() => {
  docHost.document = originalDocument;
  locationHost.location = undefined;
  navHost.navigator = originalNavigator;
  previewHost.confirm = undefined;
  previewHost.htmx = originalHtmx;
},);

const IMAGE = { id: "a1", filename: "cat.png", mime_type: "image/png", size_bytes: 2048, asset_type: "image", };

describeOrSkip("openAssetPreview", () => {
  test("registers globals; fills the mounted modal; renders a signed image", async () => {
    expect(typeof previewHost.openAssetPreview,).toBe("function",);
    expect(typeof previewHost.copyAssetUrl,).toBe("function",);
    expect(typeof previewHost.downloadAsset,).toBe("function",);
    expect(typeof previewHost.deleteAssetPreview,).toBe("function",);
    serveAsset(IMAGE,);
    await previewHost.openAssetPreview!("a1",);
    expect(calls.map((c,) => c.url),).toEqual(["/api/v1/assets/a1", "/api/v1/assets/a1/signed-url/raw",],);
    const modal = doc.querySelector("#preview-modal",)!;
    expect(modal.classList.contains("open",),).toBe(true,);
    expect(modal.querySelector("[data-field='filename']",)!.textContent,).toBe("cat.png",);
    expect(modal.querySelector("[data-field='mime']",)!.textContent,).toBe("image/png",);
    expect(modal.querySelector("[data-field='size']",)!.textContent,).toBe("2.0 KB",);
    expect(modal.querySelector("[data-field='preview-body']",)!.innerHTML,).toBe(
      `<img src="http://localhost:3000/signed/raw" alt="cat.png" style="width:100%;max-height:70vh;object-fit:contain;display:block" />`,
    );

    expect(previewHost.__previewAsset?.id,).toBe("a1",);
  });

  test("falls back to the relative raw URL when signing fails, escaping metadata", async () => {
    feHandler = (url, init,) => {
      if (url === "/api/v1/assets/a1" && !init.method) { return jsonResponse({ ...IMAGE, filename: `&<>"'x`, },); }
      return jsonResponse({ url: 123, },); // non-string url → null → relative fallback
    };

    await previewHost.openAssetPreview!("a1",);
    const body = doc.querySelector("#preview-modal",)!.querySelector("[data-field='preview-body']",)!;
    expect(body.innerHTML,).toBe(
      `<img src="/api/v1/assets/a1/raw" alt="&amp;&lt;&gt;&quot;&#x27;x" style="width:100%;max-height:70vh;object-fit:contain;display:block" />`,
    );
  });

  test("hostile metadata and unknown asset_type never inject markup", async () => {
    // Media type with hostile filename metadata and a signing endpoint that
    // tries a quote breakout in the src attribute.
    feHandler = (url,) => {
      if (url === "/api/v1/assets/a1") {
        return jsonResponse({ ...IMAGE, filename: `<img src=x onerror=alert(1)>`, },);
      }

      if (url.startsWith("/api/v1/assets/a1/signed-url/",)) {
        return jsonResponse({ url: `" onerror="alert(1)" data-x="`, },);
      }

      return jsonResponse({}, 404,);
    };

    await previewHost.openAssetPreview!("a1",);
    const modal = doc.querySelector("#preview-modal",)!;
    const filenameField = modal.querySelector("[data-field='filename']",)!;
    expect(filenameField.textContent,).toBe(`<img src=x onerror=alert(1)>`,);
    const bodyHtml = modal.querySelector("[data-field='preview-body']",)!.innerHTML;
    // The attacker img never materializes as element markup...
    expect(bodyHtml,).not.toContain("<img src=x",);
    // ...and the quote breakout cannot escape the src attribute: the raw
    // `" onerror=` signature is gone, escaped to &quot; inside the value.
    expect(bodyHtml,).not.toContain(`" onerror=`,);
    expect(bodyHtml,).toContain(`&quot; onerror=&quot;alert(1)`,);
    // A non-media asset_type (wrong content-type/extension shape) falls
    // through the switch to the static literal.
    feHandler = (url,) =>
      url === "/api/v1/assets/a1"
        ? jsonResponse({ ...IMAGE, asset_type: "<script>alert(2)</script>", },)
        : jsonResponse({}, 404,);

    await previewHost.openAssetPreview!("a1",);
    const fallback = modal.querySelector("[data-field='preview-body']",)!.innerHTML;
    expect(fallback,).toBe(
      `<div style="padding:var(--space-6);text-align:center"><div class="file-icon" style="font-size:48px">📄</div></div>`,
    );

    expect(fallback,).not.toContain("<script",);
  });

  test("renders audio, video, and generic files with distinct markup", async () => {
    serveAsset(IMAGE,);
    for (
      const [assetType, prefix,] of [
        ["audio", "<audio controls",],
        ["video", "<video controls",],
        ["model", `<div style="padding:var(--space-6);text-align:center">`,],
      ] as const
    ) {
      feHandler = (url,) =>
        url === "/api/v1/assets/a1" ? jsonResponse({ ...IMAGE, asset_type: assetType, },) : jsonResponse({}, 404,);

      await previewHost.openAssetPreview!("a1",);
      const modal = doc.querySelector("#preview-modal",)!;
      expect(modal.querySelector("[data-field='preview-body']",)!.innerHTML.startsWith(prefix,),).toBe(true,);
      expect(modal.classList.contains("open",),).toBe(true,);
    }
  });

  test("formats sizes across unit boundaries", async () => {
    serveAsset(IMAGE,);
    const sizeEl = () => doc.querySelector("#preview-modal",)!.querySelector("[data-field='size']",)!.textContent;
    for (const [bytes, want,] of [[0, "0 B",], [512, "512 B",], [3_145_728, "3.0 MB",],] as const) {
      feHandler = (url,) =>
        url === "/api/v1/assets/a1" ? jsonResponse({ ...IMAGE, size_bytes: bytes, },) : jsonResponse({}, 404,);

      await previewHost.openAssetPreview!("a1",);
      expect(sizeEl(),).toBe(want,);
    }
  });

  test("keeps prior state on lookup failure; swallows throws; bails without modal", async () => {
    serveAsset(IMAGE,);
    await previewHost.openAssetPreview!("a1",);
    expect(previewHost.__previewAsset?.id,).toBe("a1",);
    feHandler = () => jsonResponse({}, 404,);
    await previewHost.openAssetPreview!("missing",);
    expect(previewHost.__previewAsset?.id,).toBe("a1",); // unchanged
    feHandler = (url,) => {
      if (url.endsWith("/signed-url/raw",)) { throw new Error("net down",); } // signed → null
      return jsonResponse({}, 404,);
    };

    await previewHost.openAssetPreview!("a1",); // signing network failure → fallback
    feHandler = () => {
      throw new Error("offline",);
    };

    await expect(previewHost.openAssetPreview!("a1",),).resolves.toBeUndefined(); // swallowed
    doc = makeDocument(); // no #modal-container, no #preview-modal
    docHost.document = doc as unknown as Document;
    calls = [];
    await previewHost.openAssetPreview!("a1",);
    expect(previewHost.__previewAsset?.id,).toBe("a1",); // recorded before bailing
    expect(calls.map((c,) => c.url),).toEqual(["/api/v1/assets/a1",],); // no modal fetch
  });

  test("encodes asset id in URL paths", async () => {
    const trickyId = "a/1?x y";
    const encoded = "/api/v1/assets/a%2F1%3Fx%20y";
    feHandler = (url,) => {
      if (url === encoded) { return jsonResponse({ ...IMAGE, id: trickyId, },); }
      if (url === `${encoded}/signed-url/raw`) { return jsonResponse({ url: "/signed/raw", },); }
      return jsonResponse({}, 404,);
    };

    await previewHost.openAssetPreview!(trickyId,);
    expect(calls.map((c,) => c.url),).toEqual([encoded, `${encoded}/signed-url/raw`,],);
  });

  test("mounts only the allowlisted static partial and refuses non-string/failed responses", async () => {
    // Lazy-mount path: no #preview-modal, but #modal-container exists.
    const container = makeEl();
    container.id = "modal-container";
    doc = makeDocument();
    docHost.document = doc as unknown as Document;
    doc.register(doc.body,);
    doc.register(container,);
    for (const id of ["asset-grid", "toast-container",]) {
      const slot = makeEl();
      slot.id = id;
      doc.register(slot,);
    }

    const mounted = { html: "", };
    const modal = makeEl();
    modal.id = "preview-modal";
    for (const field of ["filename", "mime", "size", "preview-body",]) {
      const child = makeEl();
      child.setAttribute("data-field", field,);
      modal.append(child,);
    }

    const origQ = doc.querySelector.bind(doc,);
    doc.querySelector = (sel: string,) => {
      if (sel === "#preview-modal" && mounted.html) { return modal; }
      if (sel === "#modal-container") { return container; }
      return origQ(sel,);
    };

    Object.defineProperty(container, "innerHTML", {
      get: () => mounted.html,
      set: (v: string,) => {
        mounted.html = v;
      },
      configurable: true,
    },);

    const safeFetchCalls: { url: string; opts: unknown }[] = [];
    safeFetchHandler = async (url, opts,) => {
      safeFetchCalls.push({ url, opts, },);
      return { ok: true, data: '<div id="preview-modal">ok</div>', };
    };

    serveAsset(IMAGE,);
    await previewHost.openAssetPreview!("a1",);

    // Static partial path + options used (same-origin, no JSON parse).
    expect(safeFetchCalls,).toEqual([{
      url: "/partials/gallery/preview-modal",
      opts: { parseJson: false, redirect: "follow", },
    },],);

    // Type-gated string was mounted.
    expect(mounted.html,).toBe('<div id="preview-modal">ok</div>',);

    // Non-string data: must NOT mount and must bail before render.
    const container2 = makeEl();
    container2.id = "modal-container";
    const mounted2 = { html: "sentinel", };
    Object.defineProperty(container2, "innerHTML", {
      get: () => mounted2.html,
      set: (v: string,) => {
        mounted2.html = v;
      },
      configurable: true,
    },);

    const doc2 = makeDocument();
    docHost.document = doc2 as unknown as Document;
    doc2.register(doc2.body,);
    doc2.register(container2,);
    for (const id of ["asset-grid", "toast-container",]) {
      const slot = makeEl();
      slot.id = id;
      doc2.register(slot,);
    }

    doc = doc2;
    safeFetchHandler = async () => ({ ok: true, data: { injected: true, }, } as { ok: boolean; data?: unknown });
    calls = [];
    await previewHost.openAssetPreview!("a1",);
    expect(mounted2.html,).toBe("sentinel",);
    expect(calls.map((c,) => c.url),).toEqual(["/api/v1/assets/a1",],);

    // Failed fetch: must NOT mount.
    safeFetchHandler =
      async () => ({ ok: false, error: "missing", } as { ok: boolean; data?: unknown; error?: string });

    mounted2.html = "sentinel2";
    calls = [];
    await previewHost.openAssetPreview!("a1",);
    expect(mounted2.html,).toBe("sentinel2",);
    expect(calls.map((c,) => c.url),).toEqual(["/api/v1/assets/a1",],);
  });
},);

describeOrSkip("previewEscape", () => {
  test("Escape closes the modal and restores focus; non-Escape keys ignored", async () => {
    serveAsset(IMAGE,);
    const trigger = makeEl();
    const focused: { el: FakeEl | null } = { el: null, };
    trigger.focus = () => {
      focused.el = trigger;
    };

    (doc as unknown as { activeElement: FakeEl | null }).activeElement = trigger;
    await previewHost.openAssetPreview!("a1",);
    const modal = doc.querySelector("#preview-modal",)!;
    expect(modal.classList.contains("open",),).toBe(true,);
    doc.fireKey("Enter",);
    expect(modal.classList.contains("open",),).toBe(true,);
    expect(focused.el,).toBeNull();
    doc.fireKey("Escape",);
    expect(modal.classList.contains("open",),).toBe(false,);
    expect(focused.el,).toBe(trigger,);
  });
},);

describeOrSkip("copyAssetUrl", () => {
  test("copies origin-prefixed signed URL; no-ops without asset; errors on failure", async () => {
    await previewHost.copyAssetUrl!();
    expect(clipboardWrites,).toEqual([],); // no asset recorded yet
    serveAsset(IMAGE,);
    await previewHost.openAssetPreview!("a1",);
    await previewHost.copyAssetUrl!();
    expect(clipboardWrites,).toEqual(["http://localhost:3000/signed/raw",],);
    expect(doc.querySelector("#toast-container",)!.children[0]!.className,).toBe("toast success",);
    clipboardFails = true;
    await previewHost.copyAssetUrl!();
    expect(doc.querySelector("#toast-container",)!.children[1]!.className,).toBe("toast error",);
  });
},);

describeOrSkip("downloadAsset", () => {
  test("clicks a detached anchor; signed URL preferred, endpoint fallback", async () => {
    serveAsset(IMAGE,);
    await previewHost.openAssetPreview!("a1",);
    const anchors: FakeEl[] = [];
    const append = doc.body.append.bind(doc.body,);
    doc.body.append = (...els: FakeEl[]) => {
      anchors.push(...els,);
      append(...els,);
    };

    await previewHost.downloadAsset!();
    expect(anchors[0]!.href,).toBe("http://localhost:3000/signed/download",);
    expect(anchors[0]!.download,).toBe("cat.png",);
    expect(doc.body.children.length,).toBe(0,); // anchor removed after click
    previewHost.__previewAsset = { id: "a2", };
    feHandler = (url,) => url.endsWith("/signed-url/download",) ? jsonResponse({}, 500,) : jsonResponse({}, 404,);
    await previewHost.downloadAsset!(); // fallback path; name defaults to "asset"
    expect(anchors[1]!.download,).toBe("asset",);
    expect(anchors[1]!.href,).toBe("/api/v1/assets/a2/download",);
    previewHost.__previewAsset = { id: "a3", filename: "x.bin", };
    doc.body.append = () => {
      throw new Error("no dom",); // download failure → module catch → toast
    };

    feHandler = () => jsonResponse({ url: "/signed/dl", },);
    await previewHost.downloadAsset!();
    expect(doc.querySelector("#toast-container",)!.children[0]!.className,).toBe("toast error",);
  });
},);

describeOrSkip("deleteAssetPreview", () => {
  test("deletes after confirm and closes the modal; guards and errors otherwise", async () => {
    expect(await previewHost.deleteAssetPreview!(),).toBe(false,); // no asset → nothing sent
    serveAsset(IMAGE,);
    await previewHost.openAssetPreview!("a1",);
    const afterOpen = calls.length;
    confirmAnswer = false;
    expect(await previewHost.deleteAssetPreview!(),).toBe(false,); // declined confirm → no DELETE
    expect(calls.length,).toBe(afterOpen,);
    confirmAnswer = true;
    feHandler = () => {
      throw new Error("offline",); // network failure → module catch → toast
    };

    expect(await previewHost.deleteAssetPreview!(),).toBe(false,);
    expect(doc.querySelector("#preview-modal",)!.classList.contains("open",),).toBe(true,);
    expect(doc.querySelector("#toast-container",)!.children[0]!.className,).toBe("toast error",);
    feHandler = null;
    serveAsset(IMAGE,);
    expect(await previewHost.deleteAssetPreview!(),).toBe(true,); // success signal
    expect(calls.at(-1,)?.opts.method,).toBe("DELETE",);
    expect(doc.querySelector("#preview-modal",)!.classList.contains("open",),).toBe(false,);
    expect(previewHost.__previewAsset,).toBeNull();
    expect(htmxTriggers,).toEqual(["load",],);
  });
},);

describeOrSkip("asset id path encoding", () => {
  const RAW_ID = "a/b%c";
  const ENCODED_ID = "a%2Fb%25c";

  test("open and delete encode the asset id in the path segment", async () => {
    feHandler = (url, init,) =>
      url === `/api/v1/assets/${ENCODED_ID}` && !init.method
        ? jsonResponse({ ...IMAGE, id: RAW_ID, },)
        : jsonResponse({},);

    await previewHost.openAssetPreview!(RAW_ID,);
    expect(calls[0]!.url,).toBe(`/api/v1/assets/${ENCODED_ID}`,);
    expect(doc.querySelector("#preview-modal",)!.classList.contains("open",),).toBe(true,);

    previewHost.__previewAsset = { id: RAW_ID, };
    expect(await previewHost.deleteAssetPreview!(),).toBe(true,);
    const del = calls.at(-1,)!;
    expect(del.opts.method,).toBe("DELETE",);
    expect(del.url,).toBe(`/api/v1/assets/${ENCODED_ID}`,);
  });
},);
