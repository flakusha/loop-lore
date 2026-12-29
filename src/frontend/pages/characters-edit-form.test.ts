// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Behavioral tests for the character edit form page logic.
 *
 * Covers the new appearance + defaultOutfit fields: the save payload mirrors
 * every edit-* input into the PUT body, and avatar upload/clear wire the
 * hidden input + preview + toast calls.
 *
 * `./fe-fetch` is the module seam (mocked — no network); the DOM and sibling
 * page modules (`./shared`, `../ui`) are stubbed on globalThis with
 * listener-stashing fakes.
 */
import "../alpine/i18n.test-helper";
import { afterEach, beforeEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { t, } from "../alpine/i18n";

// Serial: tests share the module-level fetch log and the DOM/toast stubs — --concurrent interleaving breaks them.
const test = bunTest.serial;

let fetchCalls: { url: string; opts?: RequestInit }[] = [];
let feHandler: ((url: string, opts?: RequestInit,) => Response | Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("../fe-fetch", () => ({
    feFetch: async (url: string, opts: RequestInit = {},) => {
      fetchCalls.push({ url, opts, },);
      if (!feHandler) { return new Response("{}", { status: 404, },); }
      return feHandler(url, opts,);
    },
    getCsrfToken: () => "",
  }),);

  mock.module("../ui", () => ({
    showToast: (type: string, message: string,) => {
      toastCalls.push({ type, message, },);
    },
    t,
  }),);

  mock.module("./shared", () => ({
    escapeHtml: (s: string,) =>
      s.replace(/[&<>"']/g, (c,) => {
        switch (c) {
          case "&":
            return "&amp;";
          case "<":
            return "&lt;";
          case ">":
            return "&gt;";
          case '"':
            return "&quot;";
          default:
            return "&#39;";
        }
      },),
  }),);
}

let toastCalls: { type: string; message: string }[] = [];

// ── fake DOM ────────────────────────────────────────────────

interface FakeEl {
  value: string;
  innerHTML: string;
  textContent: string;
  style: Record<string, string>;
  checked: boolean;
  dataset: Record<string, string>;
  disabled: boolean;
}

function makeEl(value = "",): FakeEl {
  return { value, innerHTML: "", textContent: "", style: {}, checked: false, dataset: {}, disabled: false, };
}

const host = globalThis as unknown as {
  document?: unknown;
  location?: unknown;
};

const originalDocument = host.document;
const originalLocation = host.location;
let els: Map<string, FakeEl>;
let altGreetingEls: FakeEl[];
let rigButtons: FakeEl[];
let appendedNodes: unknown[];
let assignedUrls: string[];

const page = globalThis as unknown as {
  initActorPinTosWarning: () => void;
  onActorPinProviderInput: () => void;
  onActorPinTosAckChange: (input: { checked: boolean },) => void;
  saveCharacterEdit: (characterId: string,) => Promise<void>;
  uploadAvatar: (input: HTMLInputElement,) => Promise<void>;
  uploadVoiceSample: (input: HTMLInputElement, targetId?: string,) => Promise<void>;
  updateAvatarFocusPreview: (event?: Event,) => void;
  clearAvatar: () => void;
  clearVoiceSample: () => void;
};

const globalsExtra = globalThis as unknown & Record<string, unknown>;

beforeEach(() => {
  fetchCalls = [];
  toastCalls = [];
  feHandler = null;
  els = new Map();
  altGreetingEls = [];
  rigButtons = [];
  appendedNodes = [];
  assignedUrls = [];
  host.document = {
    querySelector: (sel: string,) => (sel.startsWith("#",) ? els.get(sel.slice(1,),) ?? null : null),
    querySelectorAll: (sel: string,) => {
      if (sel === ".alt-greeting-input") { return altGreetingEls; }
      if (sel.includes("data-rig-action",)) { return rigButtons; }
      return [];
    },
    getElementById: (id: string,) => els.get(id,) ?? null,
    body: {
      append: (...nodes: unknown[]) => {
        appendedNodes.push(...nodes,);
      },
    },
    createElement: () => makeEl(),
  } as unknown as Document;

  host.location = {
    assign: (url: string,) => {
      assignedUrls.push(url,);
    },
  };
},);

afterEach(() => {
  host.document = originalDocument;
  host.location = originalLocation;
  delete globalsExtra.saveInternalTraits;
  delete globalsExtra.saveProactiveConfig;
},);

function seedForm(values: Record<string, string>,): void {
  for (const [id, value,] of Object.entries(values,)) {
    els.set(id, makeEl(value,),);
  }

  els.set("avatar-preview", makeEl(),);
}

describeOrSkip("saveCharacterEdit", () => {
  test("mirrors appearance + defaultOutfit into the PUT body on success", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "edit-desc": "A singer",
      "edit-system": "You are Aria.",
      "edit-personality": "warm",
      "edit-appearance": "Tall with silver hair",
      "edit-outfit": "travel-gear",
      "edit-greeting": "Hello!",
      "edit-scenario": "At the tavern",
      "edit-example": "<user>hi</user>",
      "edit-post-history": "keep it short",
      "char-avatar-id": "av1",
      "char-data-version": "7",
      "edit-avatar-focus-x": "25",
      "edit-avatar-focus-y": "80",
      "edit-content-rating": "nsfw_moderate",
    },);

    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    // Actor PUT + the avatar_circle transform mirror.
    expect(fetchCalls.length,).toBe(2,);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/actors/actor-aria",);
    expect(fetchCalls[1]!.url,).toBe("/api/v1/assets/av1/transform",);
    expect(fetchCalls[1]!.opts!.method,).toBe("PUT",);
    expect(JSON.parse(fetchCalls[1]!.opts!.body as string,),).toEqual({
      context: "avatar_circle",
      focalPointX: 0.25,
      focalPointY: 0.8,
    },);

    const body = JSON.parse(fetchCalls[0]!.opts!.body as string,) as Record<string, unknown>;
    expect(body["appearance"],).toBe("Tall with silver hair",);
    expect(body["defaultOutfit"],).toBe("travel-gear",);
    expect(body["displayName"],).toBe("Aria",);
    // CHAR-1: the loaded version must ride along with every save.
    expect(body["contentVersion"],).toBe(7,);
    expect(body["avatarFocusX"],).toBe(25,);
    expect(body["avatarFocusY"],).toBe(80,);
    expect(toastCalls,).toEqual([{ type: "success", message: "Character saved", },],);
    expect(assignedUrls,).toEqual(["/views/characters",],);
  });

  test("saves alternate greetings from the repeatable control", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "2",
      "edit-alt-greeting-rows": "",
    },);

    altGreetingEls = [makeEl("First",), makeEl("Second",),];
    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const put = fetchCalls.find((c,) => c.opts?.method === "PUT")!;
    const body = JSON.parse(put.opts!.body as string,) as Record<string, unknown>;
    expect(body["alternateGreetings"],).toEqual(["First", "Second",],);
  });

  test("sends an empty array when every alternate greeting was removed", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "2",
      "edit-alt-greeting-rows": "",
    },);

    altGreetingEls = [];
    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const put = fetchCalls.find((c,) => c.opts?.method === "PUT")!;
    const body = JSON.parse(put.opts!.body as string,) as Record<string, unknown>;
    expect(body["alternateGreetings"],).toEqual([],);
  });

  test("omits alternate greetings when an older form has no control", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", "char-data-version": "2", },);
    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const put = fetchCalls.find((c,) => c.opts?.method === "PUT")!;
    const body = JSON.parse(put.opts!.body as string,) as Record<string, unknown>;
    expect("alternateGreetings" in body,).toBe(false,);
  });

  test("sends non-empty alternate greetings in DOM order", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", "char-data-version": "3", },);
    els.set("edit-alt-greeting-rows", makeEl(),);
    (host.document as Record<string, unknown>)["querySelectorAll"] = () => [
      makeEl("First greeting",),
      makeEl("   ",),
      makeEl("Second greeting",),
    ];

    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const body = JSON.parse(fetchCalls[0]!.opts!.body as string,) as Record<string, unknown>;
    expect(body["alternateGreetings"],).toEqual(["First greeting", "Second greeting",],);
  });

  test("sends the trimmed actor pin on save", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "3",
      "edit-actor-pin-provider": "  pin-prov ",
      "edit-actor-pin-model": "pin-model",
    },);

    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    // Save first flushes the restriction verdict, so the PUT is not
    // necessarily the first fetch.
    const put = fetchCalls.find((c,) => c.opts?.method === "PUT")!;
    const body = JSON.parse(put.opts!.body as string,) as Record<string, unknown>;
    expect(body["actorPin"],).toEqual({ provider: "pin-prov", model: "pin-model", },);
  });

  test("sends null actor pin halves when the pin inputs are blank (clears the pin)", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "3",
      "edit-actor-pin-provider": "",
      "edit-actor-pin-model": "   ",
    },);

    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const body = JSON.parse(fetchCalls[0]!.opts!.body as string,) as Record<string, unknown>;
    expect(body["actorPin"],).toEqual({ provider: null, model: null, },);
  });

  test("omits actorPin when the pin inputs are absent", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", "char-data-version": "3", },);
    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const body = JSON.parse(fetchCalls[0]!.opts!.body as string,) as Record<string, unknown>;
    expect("actorPin" in body,).toBe(false,);
  });

  test("toasts when the avatar_circle transform write fails", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-avatar-id": "av1",
      "edit-avatar-focus-x": "25",
      "edit-avatar-focus-y": "80",
    },);

    feHandler = (url,) => {
      if (url === "/api/v1/assets/av1/transform") { throw new Error("boom",); }
      return new Response("{}", { status: 200, },);
    };

    await page.saveCharacterEdit("actor-aria",);

    expect(toastCalls,).toContainEqual({ type: "error", message: "Failed to save character", },);
    expect(assignedUrls,).toEqual(["/views/characters",],);
  });

  test("omits defaultOutfit when the outfit input is blank", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", "edit-outfit": "", },);
    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const body = JSON.parse(fetchCalls[0]!.opts!.body as string,) as Record<string, unknown>;
    expect("defaultOutfit" in body,).toBe(false,);
    expect(body["appearance"],).toBe("",);
  });

  test("shows the server error message when the PUT fails", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", },);
    feHandler = () => new Response(JSON.stringify({ message: "Duplicate outfit id", },), { status: 400, },);

    await page.saveCharacterEdit("actor-aria",);

    expect(toastCalls,).toEqual([{ type: "error", message: "Duplicate outfit id", },],);
    expect(assignedUrls,).toEqual([],);
  });

  test("shows the fallback message when the PUT throws", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", },);
    feHandler = () => {
      throw new Error("boom",);
    };

    await page.saveCharacterEdit("actor-aria",);

    expect(toastCalls,).toEqual([{ type: "error", message: "Failed to save character", },],);
  });
},);

describeOrSkip("uploadAvatar / clearAvatar", () => {
  test("uploadAvatar stores the asset id and renders the preview", async () => {
    await import("./characters-edit-form");
    seedForm({ "char-avatar-id": "", },);
    feHandler = (url,) => {
      expect(url,).toBe("/api/v1/assets",);
      return new Response(JSON.stringify({ id: "av2<script>", },), { status: 200, },);
    };

    const file = new File(["x",], "avatar.png", { type: "image/png", },);
    const input = { files: [file,], } as unknown as HTMLInputElement;

    await page.uploadAvatar(input,);

    expect(els.get("char-avatar-id",)!.value,).toBe("av2<script>",);
    // Hostile id must be escaped, never interpolated raw.
    expect(els.get("avatar-preview",)!.innerHTML,).toContain("av2&lt;script&gt;",);
    expect(els.get("avatar-preview",)!.innerHTML,).not.toContain("<script>",);
    expect(toastCalls,).toEqual([{ type: "success", message: "Avatar uploaded — save to apply", },],);
  });

  test("uploadAvatar toasts and keeps state on failure", async () => {
    await import("./characters-edit-form");
    seedForm({ "char-avatar-id": "av1", },);
    feHandler = () => new Response("{}", { status: 500, },);
    const file = new File(["x",], "avatar.png", { type: "image/png", },);

    await page.uploadAvatar({ files: [file,], } as unknown as HTMLInputElement,);

    expect(els.get("char-avatar-id",)!.value,).toBe("av1",);
    expect(toastCalls,).toEqual([{ type: "error", message: "Avatar upload failed", },],);
  });

  test("uploadAvatar is a no-op without a file", async () => {
    await import("./characters-edit-form");
    seedForm({},);

    await page.uploadAvatar({} as HTMLInputElement,);

    expect(fetchCalls.length,).toBe(0,);
    expect(toastCalls,).toEqual([],);
  });

  test("clearAvatar resets the hidden input and preview", async () => {
    await import("./characters-edit-form");
    seedForm({ "char-avatar-id": "av1", },);

    page.clearAvatar();

    expect(els.get("char-avatar-id",)!.value,).toBe("",);
    expect(els.get("avatar-preview",)!.innerHTML,).toBe("<span>👤</span>",);
    expect(toastCalls,).toEqual([{ type: "info", message: "Avatar cleared — save to apply", },],);
  });
},);

describeOrSkip("updateAvatarFocusPreview", () => {
  test("mirrors sliders into readouts and the preview crop", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-avatar-focus-x": "25", "edit-avatar-focus-y": "80", },);
    els.set("edit-avatar-focus-x-val", makeEl(),);
    els.set("edit-avatar-focus-y-val", makeEl(),);
    const img = makeEl();
    els.set("avatar-preview img", img,);

    page.updateAvatarFocusPreview();

    expect(els.get("edit-avatar-focus-x-val",)!.textContent,).toBe("25",);
    expect(els.get("edit-avatar-focus-y-val",)!.textContent,).toBe("80",);
    expect(img.style.objectPosition,).toContain("25%",);
    expect(img.style.objectPosition,).toContain("80%",);
  });

  test("prefills sliders from the explicit avatar_circle row", async () => {
    await import("./characters-edit-form");
    seedForm({
      "char-avatar-id": "av-circle-1",
      "edit-avatar-focus-x": "50",
      "edit-avatar-focus-y": "50",
    },);

    els.set("edit-avatar-focus-x-val", makeEl(),);
    els.set("edit-avatar-focus-y-val", makeEl(),);
    els.set("avatar-preview img", makeEl(),);
    // The loader goes through fe-fetch, which this file mocks.
    const urls: string[] = [];
    feHandler = (url,) => {
      urls.push(url,);
      return new Response(JSON.stringify({ focal_point_x: 0.2, focal_point_y: 0.9, },), { status: 200, },);
    };

    page.updateAvatarFocusPreview();
    await new Promise((resolve,) => setTimeout(resolve, 0,));

    expect(urls[0],).toContain("/api/v1/assets/av-circle-1/transform?context=avatar_circle&explicit=1",);
    expect(els.get("edit-avatar-focus-x",)!.value,).toBe("20",);
    expect(els.get("edit-avatar-focus-y",)!.value,).toBe("90",);
    expect(els.get("avatar-preview img",)!.style["objectPosition"],).toBe("20% 90%",);
  });

  test("does not clobber a slider dragged before the row resolves", async () => {
    await import("./characters-edit-form");
    seedForm({
      "char-avatar-id": "av-circle-2",
      "edit-avatar-focus-x": "50",
      "edit-avatar-focus-y": "50",
    },);

    els.set("edit-avatar-focus-x-val", makeEl(),);
    els.set("edit-avatar-focus-y-val", makeEl(),);
    els.set("avatar-preview img", makeEl(),);
    let resolveRow: (response: Response,) => void = () => {};
    feHandler = () =>
      new Promise<Response>((resolve,) => {
        resolveRow = resolve;
      },);

    page.updateAvatarFocusPreview();
    // The user drags while the row fetch is still in flight.
    els.get("edit-avatar-focus-x",)!.value = "70";
    resolveRow(new Response(JSON.stringify({ focal_point_x: 0.2, focal_point_y: 0.9, },), { status: 200, },),);
    await new Promise((resolve,) => setTimeout(resolve, 0,));

    expect(els.get("edit-avatar-focus-x",)!.value,).toBe("70",);
    expect(els.get("edit-avatar-focus-y",)!.value,).toBe("50",);
  });

  test("ignores the row after an input event marks the asset dirty", async () => {
    await import("./characters-edit-form");
    seedForm({
      "char-avatar-id": "av-circle-3",
      "edit-avatar-focus-x": "50",
      "edit-avatar-focus-y": "50",
    },);

    els.set("edit-avatar-focus-x-val", makeEl(),);
    els.set("edit-avatar-focus-y-val", makeEl(),);
    els.set("avatar-preview img", makeEl(),);
    let resolveRow: (response: Response,) => void = () => {};
    feHandler = () =>
      new Promise<Response>((resolve,) => {
        resolveRow = resolve;
      },);

    page.updateAvatarFocusPreview();
    // A real drag fires the slider's input handler, then re-runs the preview.
    els.get("edit-avatar-focus-x",)!.value = "70";
    page.updateAvatarFocusPreview(new Event("input",),);
    resolveRow(new Response(JSON.stringify({ focal_point_x: 0.2, focal_point_y: 0.9, },), { status: 200, },),);
    await new Promise((resolve,) => setTimeout(resolve, 0,));

    expect(els.get("edit-avatar-focus-x",)!.value,).toBe("70",);
    expect(els.get("edit-avatar-focus-y",)!.value,).toBe("50",);
  });

  test("is a no-op without a preview image", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-avatar-focus-x": "25", "edit-avatar-focus-y": "80", },);

    page.updateAvatarFocusPreview();

    expect(els.get("edit-avatar-focus-x-val",),).toBeUndefined();
  });
},);

describeOrSkip("saveCharacterEdit hooks", () => {
  test("runs the internal-traits and proactive hooks when installed", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", },);
    feHandler = () => new Response("{}", { status: 200, },);
    const hooked: string[] = [];
    globalsExtra.saveInternalTraits = async (id: string,) => void hooked.push("traits:" + id,);
    globalsExtra.saveProactiveConfig = async (id: string,) => void hooked.push("proactive:" + id,);

    await page.saveCharacterEdit("actor-aria",);

    expect(hooked,).toEqual(["traits:actor-aria", "proactive:actor-aria",],);
    expect(assignedUrls,).toEqual(["/views/characters",],);
  });

  test("shows the default message when the failure body is not JSON", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", },);
    feHandler = () => new Response("{{not json", { status: 400, },);

    await page.saveCharacterEdit("actor-aria",);

    expect(toastCalls,).toEqual([{ type: "error", message: "Failed to save character", },],);
  });

  test("shows the default message when the failure body has none", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", },);
    feHandler = () => new Response("{}", { status: 400, },);

    await page.saveCharacterEdit("actor-aria",);

    expect(toastCalls,).toEqual([{ type: "error", message: "Failed to save character", },],);
  });
},);

describeOrSkip("uploadAvatar failure", () => {
  test("uploadAvatar toasts when the upload throws", async () => {
    await import("./characters-edit-form");
    seedForm({ "char-avatar-id": "av1", },);
    feHandler = () => {
      throw new Error("boom",);
    };

    const file = new File(["x",], "avatar.png", { type: "image/png", },);

    await page.uploadAvatar({ files: [file,], } as unknown as HTMLInputElement,);

    expect(els.get("char-avatar-id",)!.value,).toBe("av1",);
    expect(toastCalls,).toEqual([{ type: "error", message: "Avatar upload failed", },],);
  });
},);

describeOrSkip("uploadVoiceSample", () => {
  test("is a no-op without a file", async () => {
    await import("./characters-edit-form");
    seedForm({},);

    await page.uploadVoiceSample({} as HTMLInputElement,);

    expect(fetchCalls.length,).toBe(0,);
    expect(toastCalls,).toEqual([],);
  });

  test("rejects non-audio files", async () => {
    await import("./characters-edit-form");
    seedForm({},);
    const file = new File(["x",], "pic.png", { type: "image/png", },);

    await page.uploadVoiceSample({ files: [file,], } as unknown as HTMLInputElement,);

    expect(fetchCalls.length,).toBe(0,);
    expect(toastCalls,).toEqual([{ type: "error", message: "Voice sample must be an audio file", },],);
  });

  test("stores the uploaded sample id on success", async () => {
    await import("./characters-edit-form");
    seedForm({ "char-voice-id": "", },);
    feHandler = () => new Response(JSON.stringify({ id: "v1", },), { status: 200, },);
    const file = new File(["x",], "take.mp3", { type: "audio/mpeg", },);

    await page.uploadVoiceSample({ files: [file,], } as unknown as HTMLInputElement,);

    expect(els.get("char-voice-id",)!.value,).toBe("v1",);
    expect(toastCalls,).toEqual([{ type: "success", message: "Voice sample uploaded — save to apply", },],);
  });

  test("toasts and keeps state on failure", async () => {
    await import("./characters-edit-form");
    seedForm({ "char-voice-id": "v0", },);
    feHandler = () => new Response("{}", { status: 500, },);
    const file = new File(["x",], "take.mp3", { type: "audio/mpeg", },);

    await page.uploadVoiceSample({ files: [file,], } as unknown as HTMLInputElement,);

    expect(els.get("char-voice-id",)!.value,).toBe("v0",);
    expect(toastCalls,).toEqual([{ type: "error", message: "Voice sample upload failed", },],);
  });

  test("toasts when the upload throws", async () => {
    await import("./characters-edit-form");
    seedForm({ "char-voice-id": "v0", },);
    feHandler = () => {
      throw new Error("boom",);
    };

    const file = new File(["x",], "take.mp3", { type: "audio/mpeg", },);

    await page.uploadVoiceSample({ files: [file,], } as unknown as HTMLInputElement,);

    expect(els.get("char-voice-id",)!.value,).toBe("v0",);
    expect(toastCalls,).toEqual([{ type: "error", message: "Voice sample upload failed", },],);
  });

  test("targets another hidden input when given", async () => {
    await import("./characters-edit-form");
    seedForm({ "create-voice-id": "", },);
    feHandler = () => new Response(JSON.stringify({ id: "v9", },), { status: 200, },);
    const file = new File(["x",], "take.mp3", { type: "audio/mpeg", },);

    await page.uploadVoiceSample({ files: [file,], } as unknown as HTMLInputElement, "create-voice-id",);

    expect(els.get("create-voice-id",)!.value,).toBe("v9",);
  });
},);

describeOrSkip("clearVoiceSample", () => {
  test("clears the id and flags removal", async () => {
    await import("./characters-edit-form");
    seedForm({ "char-voice-id": "v0", "char-voice-remove": "", },);

    page.clearVoiceSample();

    expect(els.get("char-voice-id",)!.value,).toBe("",);
    expect(els.get("char-voice-remove",)!.value,).toBe("1",);
    expect(toastCalls,).toEqual([{ type: "info", message: "Voice sample removed — save to apply", },],);
  });
},);

describeOrSkip("saveCharacterEdit voice removal", () => {
  test("sends the remove flag when the sample was cleared", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", "char-voice-id": "", "char-voice-remove": "1", },);
    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const body = JSON.parse(fetchCalls[0]!.opts!.body as string,) as Record<string, unknown>;
    expect(body["removeVoiceSample"],).toBe(true,);
  });

  test("omits the remove flag when untouched", async () => {
    await import("./characters-edit-form");
    seedForm({ "edit-name": "Aria", },);
    feHandler = () => new Response("{}", { status: 200, },);

    await page.saveCharacterEdit("actor-aria",);

    const body = JSON.parse(fetchCalls[0]!.opts!.body as string,) as Record<string, unknown>;
    expect("removeVoiceSample" in body,).toBe(false,);
  });
},);

describeOrSkip("saveCharacterEdit actor-pin ToS warning", () => {
  const sleep = async (ms: number,): Promise<void> => {
    await new Promise((resolve,) => {
      setTimeout(resolve, ms,);
    },);
  };

  test("restricted pin warns, blocks save until acked, and form re-open resets ack", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "3",
      "edit-actor-pin-provider": "tos-restricted-prov",
      "edit-actor-pin-model": "pin-model",
      "edit-actor-pin-tos-warning": "",
      "edit-actor-pin-tos-warning-text": "",
      "edit-actor-pin-tos-ack": "",
    },);

    feHandler = (url,) =>
      url.includes("/restriction",)
        ? new Response(
          JSON.stringify({ name: "tos-restricted-prov", restriction: "coding-plan-restricted", },),
          { status: 200, },
        )
        : new Response("{}", { status: 200, },);

    page.onActorPinProviderInput();
    await sleep(350,);

    const warning = els.get("edit-actor-pin-tos-warning",)!;
    expect(warning.style["display"],).toBe("",);
    expect(els.get("edit-actor-pin-tos-warning-text",)!.textContent,).toContain("coding-plan-restricted",);

    const fetchesBefore = fetchCalls.length;
    await page.saveCharacterEdit("actor-aria",);
    expect(fetchCalls.length,).toBe(fetchesBefore,);
    expect(toastCalls,).toEqual([{
      type: "error",
      message: "Acknowledge the plan restriction for the pinned provider before saving.",
    },],);

    const ack = els.get("edit-actor-pin-tos-ack",)!;
    ack.checked = true;
    page.onActorPinTosAckChange(ack,);
    await page.saveCharacterEdit("actor-aria",);
    expect(assignedUrls,).toEqual(["/views/characters",],);

    // Form re-open resets the ack (cached restricted verdict warns again).
    toastCalls = [];
    page.initActorPinTosWarning();
    expect(ack.checked,).toBe(false,);
    await page.saveCharacterEdit("actor-aria",);
    expect(toastCalls[0]!.type,).toBe("error",);
  });

  test("unrestricted pin shows no warning and saves", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "3",
      "edit-actor-pin-provider": "tos-plain-prov",
      "edit-actor-pin-model": "pin-model",
      "edit-actor-pin-tos-warning": "",
      "edit-actor-pin-tos-warning-text": "",
      "edit-actor-pin-tos-ack": "",
    },);

    feHandler = (url,) =>
      url.includes("/restriction",)
        ? new Response(JSON.stringify({ name: "tos-plain-prov", restriction: null, },), { status: 200, },)
        : new Response("{}", { status: 200, },);

    page.onActorPinProviderInput();
    await sleep(350,);

    expect(els.get("edit-actor-pin-tos-warning",)!.style["display"],).toBe("none",);
    await page.saveCharacterEdit("actor-aria",);
    expect(assignedUrls,).toEqual(["/views/characters",],);
    expect(toastCalls,).toEqual([{ type: "success", message: "Character saved", },],);
  });

  test("save raced ahead of the debounce blocks on the fresh restricted verdict", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "3",
      "edit-actor-pin-provider": "tos-race-prov",
      "edit-actor-pin-model": "pin-model",
      "edit-actor-pin-tos-warning": "",
      "edit-actor-pin-tos-warning-text": "",
      "edit-actor-pin-tos-ack": "",
    },);

    feHandler = (url,) =>
      url.includes("/restriction",)
        ? new Response(
          JSON.stringify({ name: "tos-race-prov", restriction: "coding-plan-restricted", },),
          { status: 200, },
        )
        : new Response("{}", { status: 200, },);

    page.onActorPinProviderInput();
    // No sleep: the save must flush the 300ms debounce, not read pending
    // as unrestricted.
    await page.saveCharacterEdit("actor-aria",);
    expect(assignedUrls,).toEqual([],);
    expect(fetchCalls.some((c,) => c.opts?.method === "PUT"),).toBe(false,);
    expect(toastCalls,).toEqual([{
      type: "error",
      message: "Acknowledge the plan restriction for the pinned provider before saving.",
    },],);
  });

  test("save raced ahead of the debounce saves on the fresh unrestricted verdict", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "3",
      "edit-actor-pin-provider": "tos-race-plain-prov",
      "edit-actor-pin-model": "pin-model",
      "edit-actor-pin-tos-warning": "",
      "edit-actor-pin-tos-warning-text": "",
      "edit-actor-pin-tos-ack": "",
    },);

    feHandler = (url,) =>
      url.includes("/restriction",)
        ? new Response(JSON.stringify({ name: "tos-race-plain-prov", restriction: null, },), { status: 200, },)
        : new Response("{}", { status: 200, },);

    page.onActorPinProviderInput();
    await page.saveCharacterEdit("actor-aria",);
    expect(assignedUrls,).toEqual(["/views/characters",],);
    expect(toastCalls,).toEqual([{ type: "success", message: "Character saved", },],);
  });

  test("restriction fetch failure at save falls back to no warning and saves", async () => {
    await import("./characters-edit-form");
    seedForm({
      "edit-name": "Aria",
      "char-data-version": "3",
      "edit-actor-pin-provider": "tos-race-fail-prov",
      "edit-actor-pin-model": "pin-model",
      "edit-actor-pin-tos-warning": "",
      "edit-actor-pin-tos-warning-text": "",
      "edit-actor-pin-tos-ack": "",
    },);

    feHandler = (url,) => {
      if (url.includes("/restriction",)) { throw new Error("offline",); }
      return new Response("{}", { status: 200, },);
    };

    page.onActorPinProviderInput();
    await page.saveCharacterEdit("actor-aria",);
    expect(assignedUrls,).toEqual(["/views/characters",],);
    expect(toastCalls,).toEqual([{ type: "success", message: "Character saved", },],);
  });
},);

type RigGlobals = {
  attachRigManifest: (actorId: string,) => void;
  detachRigManifest: (actorId: string,) => Promise<void>;
  refreshRigStatus: (actorId: string,) => Promise<void>;
  previewRigManifest: (actorId: string,) => Promise<void>;
  useRigAsAvatar: (actorId: string,) => Promise<void>;
  saveRigAsEmotionAvatar: (actorId: string,) => Promise<void>;
  downloadRigPng: (actorId: string,) => Promise<void>;
};

const rigPage = globalThis as unknown as RigGlobals;

function makeCanvasStub() {
  const draws: unknown[][] = [];
  let clearRects = 0;

  return {
    width: 0,
    height: 0,
    style: {} as Record<string, string>,
    draws,
    get clearRects() {
      return clearRects;
    },
    getContext: () => ({
      clearRect: () => {
        clearRects++;
      },
      drawImage: (...args: unknown[]) => {
        draws.push(args,);
      },
    }),
    toBlob: (cb: (blob: Blob | null,) => void,) => {
      cb(new Blob(["png",], { type: "image/png", },),);
    },
  };
}

const RIG_OK = {
  rigStatus: "ok",
  rig: {
    manifestAssetId: "m1",
    manifest: {
      version: "rig-manifest/v1",
      name: "suzu",
      baseSize: { w: 8, h: 9, },
      parts: [{ id: "body", assetId: "a1", z: 0, x: 1, y: 2, anchorX: 0.5, anchorY: 1, },],
    },
  },
};

describeOrSkip("rig manifest actions", () => {
  let canvas: ReturnType<typeof makeCanvasStub>;
  let anchor: { href: string; download: string; clicked: boolean; removed: boolean };
  let pickerAccept: string | null;
  let pickerOnSelect: ((asset: { id: string; filename?: string },) => Promise<void>) | null;
  let refreshEvents: CustomEvent[];
  let imageShouldFail: boolean;

  class FakeImage {
    onload: (() => void) | null = null;
    onerror: ((e?: unknown,) => void) | null = null;
    private _src = "";

    set src(v: string,) {
      this._src = v;
      queueMicrotask(() => {
        if (imageShouldFail) { this.onerror?.(); }
        else { this.onload?.(); }
      },);
    }

    get src(): string {
      return this._src;
    }
  }

  const originalDispatch = globalsExtra["dispatchEvent"];

  function seedRig(status: string, id: string,) {
    const section = makeEl();
    section.dataset["rigStatus"] = status;
    section.dataset["rigManifestAssetId"] = id;
    els.set("char-rig-section", section,);
    els.set("char-rig-status", makeEl(),);
    canvas = makeCanvasStub();
    els.set("char-rig-preview", canvas as unknown as FakeEl,);
    const btn = makeEl();
    btn.disabled = true;
    rigButtons = [btn,];
    els.set("avatar-preview", makeEl(),);
    els.set("char-avatar-id", makeEl(),);

    return { section, btn, };
  }

  function jsonResponse(body: unknown, status = 200,): Response {
    return new Response(JSON.stringify(body,), { status, headers: { "Content-Type": "application/json", }, },);
  }

  function rigGetHandler(payload: unknown,) {
    feHandler = (url,) => (url.endsWith("/rig",)
      ? jsonResponse(payload,)
      : jsonResponse({}, 404,));
  }

  beforeEach(() => {
    imageShouldFail = false;
    pickerAccept = null;
    pickerOnSelect = null;
    refreshEvents = [];
    anchor = { href: "", download: "", clicked: false, removed: false, };
    globalsExtra["Image"] = FakeImage;
    globalsExtra["openAssetPicker"] = (
      opts: { accept: string; onSelect: (a: { id: string; filename?: string },) => Promise<void> },
    ) => {
      pickerAccept = opts.accept;
      pickerOnSelect = opts.onSelect;
    };

    globalsExtra["dispatchEvent"] = (event: Event,) => {
      if (event instanceof CustomEvent) { refreshEvents.push(event,); }

      return true;
    };

    const doc = host.document as unknown as Record<string, unknown>;
    doc["createElement"] = (tag: string,) => {
      if (tag === "a") {
        return {
          get href() {
            return anchor.href;
          },
          set href(v: string,) {
            anchor.href = v;
          },
          get download() {
            return anchor.download;
          },
          set download(v: string,) {
            anchor.download = v;
          },
          click: () => {
            anchor.clicked = true;
          },
          remove: () => {
            anchor.removed = true;
          },
        };
      }

      return makeEl();
    };
  },);

  afterEach(() => {
    delete globalsExtra["Image"];
    delete globalsExtra["openAssetPicker"];
    globalsExtra["dispatchEvent"] = originalDispatch;
  },);

  test("refreshRigStatus syncs dataset, status text, and button enablement on ok", async () => {
    await import("./characters-edit-form");
    const { section, btn, } = seedRig("missing", "",);
    rigGetHandler(RIG_OK,);

    await rigPage.refreshRigStatus("actor-1",);

    expect(section.dataset["rigStatus"],).toBe("ok",);
    expect(section.dataset["rigManifestAssetId"],).toBe("m1",);
    expect(btn.disabled,).toBe(false,);
    expect(els.get("char-rig-status",)!.textContent,).toBe("Manifest: suzu (m1)",);
    expect(toastCalls,).toEqual([],);
  });

  test("refreshRigStatus keeps the invalid id and disables actions", async () => {
    await import("./characters-edit-form");
    const { section, btn, } = seedRig("missing", "",);
    rigGetHandler({ rigStatus: "invalid", rigError: "bad json", manifestAssetId: "m-bad", },);

    await rigPage.refreshRigStatus("actor-1",);

    expect(section.dataset["rigStatus"],).toBe("invalid",);
    expect(section.dataset["rigManifestAssetId"],).toBe("m-bad",);
    expect(btn.disabled,).toBe(true,);
    expect(els.get("char-rig-status",)!.textContent,).toBe("Rig manifest invalid: bad json (m-bad)",);
  });

  test("refreshRigStatus renders localized rig status text", async () => {
    await import("./characters-edit-form");
    seedRig("missing", "",);
    rigGetHandler({ rigStatus: "invalid", rigError: "", manifestAssetId: "m-bad", },);
    const original = globalThis.__localeStrings;
    globalThis.__localeStrings = {
      characters: {
        rig: {
          statusNone: "Localized none",
          statusUnknownError: "Localized unknown",
          statusInvalid: "Localized invalid {reason}",
          statusInvalidWithId: "Localized invalid {reason} [{id}]",
          statusManifest: "Localized manifest {name} [{id}]",
        },
      },
    };

    try {
      await rigPage.refreshRigStatus("actor-1",);
      expect(els.get("char-rig-status",)!.textContent,).toBe("Localized invalid Localized unknown [m-bad]",);
    } finally {
      globalThis.__localeStrings = original;
    }
  });

  test("refreshRigStatus fails soft when the rig fetch fails", async () => {
    await import("./characters-edit-form");
    const { section, } = seedRig("missing", "",);
    els.get("char-rig-status",)!.textContent = "server-rendered";
    feHandler = () => jsonResponse({ message: "boom", }, 500,);

    await rigPage.refreshRigStatus("actor-1",);

    expect(section.dataset["rigStatus"],).toBe("missing",);
    expect(els.get("char-rig-status",)!.textContent,).toBe("server-rendered",);
    expect(toastCalls,).toEqual([],);
  });

  test("previewRigManifest renders parts to the canvas when ready", async () => {
    await import("./characters-edit-form");
    seedRig("ok", "m1",);
    rigGetHandler(RIG_OK,);

    await rigPage.previewRigManifest("actor-1",);

    expect(fetchCalls.map((c,) => c.url),).toEqual(["/api/v1/actors/actor-1/rig",],);
    expect(canvas.width,).toBe(8,);
    expect(canvas.height,).toBe(9,);
    expect(canvas.clearRects,).toBe(1,);
    expect(canvas.draws,).toHaveLength(1,);
    expect(canvas.style["display"],).toBe("block",);
    expect(els.get("char-rig-status",)!.textContent,).toBe("Manifest: suzu (m1)",);
    expect(toastCalls,).toEqual([{ type: "success", message: "Rig preview rendered", },],);
  });

  test("previewRigManifest blocks without a ready rig and makes no fetch", async () => {
    await import("./characters-edit-form");
    seedRig("missing", "",);

    await rigPage.previewRigManifest("actor-1",);

    expect(fetchCalls,).toEqual([],);
    expect(toastCalls,).toEqual([{ type: "error", message: "Attach a valid rig manifest first.", },],);
  });

  test("previewRigManifest surfaces an invalid manifest reason", async () => {
    await import("./characters-edit-form");
    seedRig("ok", "m1",);
    rigGetHandler({ rigStatus: "invalid", rigError: "corrupt", manifestAssetId: "m1", },);

    await rigPage.previewRigManifest("actor-1",);

    expect(els.get("char-rig-status",)!.textContent,).toBe("Rig manifest invalid: corrupt (m1)",);
    expect(toastCalls,).toEqual([{ type: "error", message: "Rig manifest invalid: corrupt", },],);
  });

  test("previewRigManifest reports a missing manifest on the server", async () => {
    await import("./characters-edit-form");
    seedRig("ok", "m1",);
    rigGetHandler({ rigStatus: "missing", },);

    await rigPage.previewRigManifest("actor-1",);

    expect(toastCalls,).toEqual([{ type: "error", message: "No rig manifest attached", },],);
  });

  test("previewRigManifest reports an image load failure", async () => {
    await import("./characters-edit-form");
    seedRig("ok", "m1",);
    rigGetHandler(RIG_OK,);
    imageShouldFail = true;

    await rigPage.previewRigManifest("actor-1",);

    expect(toastCalls[0]?.type,).toBe("error",);
    expect(toastCalls[0]?.message,).toContain("Failed to load image:",);
  });

  test("rig preview errors render from the locale catalog", async () => {
    await import("./characters-edit-form");
    const original = globalThis.__localeStrings;
    globalThis.__localeStrings = {
      characters: {
        rig: {
          noRigManifestAttached: "Localized no manifest",
          previewCanvasMissing: "Localized canvas missing",
          canvasUnavailable: "Localized canvas context missing",
          imageLoadFailed: "Localized image {url}",
        },
      },
    };

    try {
      seedRig("ok", "m1",);
      rigGetHandler({ rigStatus: "missing", },);
      await rigPage.previewRigManifest("actor-1",);
      expect(toastCalls.at(-1,),).toEqual({ type: "error", message: "Localized no manifest", },);

      toastCalls.length = 0;
      seedRig("ok", "m1",);
      els.delete("char-rig-preview",);
      rigGetHandler(RIG_OK,);
      await rigPage.previewRigManifest("actor-1",);
      expect(toastCalls.at(-1,),).toEqual({ type: "error", message: "Localized canvas missing", },);

      toastCalls.length = 0;
      seedRig("ok", "m1",);
      els.set("char-rig-preview", { ...canvas, getContext: () => null, } as unknown as FakeEl,);
      rigGetHandler(RIG_OK,);
      await rigPage.previewRigManifest("actor-1",);
      expect(toastCalls.at(-1,),).toEqual({ type: "error", message: "Localized canvas context missing", },);

      toastCalls.length = 0;
      seedRig("ok", "m1",);
      rigGetHandler(RIG_OK,);
      imageShouldFail = true;
      await rigPage.previewRigManifest("actor-1",);
      expect(toastCalls.at(-1,),).toEqual({ type: "error", message: "Localized image /api/v1/assets/a1/raw", },);
    } finally {
      globalThis.__localeStrings = original;
    }
  });

  test("attachRigManifest probes, attaches, and syncs state on a json pick", async () => {
    await import("./characters-edit-form");
    const { section, btn, } = seedRig("missing", "",);
    feHandler = (url, opts,) => {
      if (url === "/api/v1/assets/asset-9/raw") { return jsonResponse({ version: "rig-manifest/v1", },); }
      if (url === "/api/v1/actors/actor-1/rig" && opts?.method === "PUT") {
        return jsonResponse({ rig: { manifestAssetId: "m9", }, },);
      }

      return jsonResponse({}, 404,);
    };

    rigPage.attachRigManifest("actor-1",);
    expect(pickerAccept,).toBe("other",);
    await pickerOnSelect!({ id: "asset-9", filename: "rig.json", },);

    expect(fetchCalls.map((c,) => c.url),).toEqual(["/api/v1/assets/asset-9/raw", "/api/v1/actors/actor-1/rig",],);
    expect(JSON.parse(fetchCalls[1]!.opts!.body as string,),).toEqual({ manifestAssetId: "asset-9", },);
    expect(section.dataset["rigManifestAssetId"],).toBe("m9",);
    expect(section.dataset["rigStatus"],).toBe("ok",);
    expect(btn.disabled,).toBe(false,);
    expect(els.get("char-rig-status",)!.textContent,).toBe("Manifest: rig.json (m9)",);
    expect(toastCalls,).toEqual([{ type: "success", message: "Rig manifest attached", },],);
  });

  test("attachRigManifest rejects a non-json pick without fetching", async () => {
    await import("./characters-edit-form");
    seedRig("missing", "",);

    rigPage.attachRigManifest("actor-1",);
    await pickerOnSelect!({ id: "a1", filename: "pic.png", },);

    expect(fetchCalls,).toEqual([],);
    expect(toastCalls,).toEqual([{ type: "error", message: "Pick a .json rig manifest file (rig-manifest/v1).", },],);
  });

  test("attachRigManifest rejects a probe that is not a rig manifest", async () => {
    await import("./characters-edit-form");
    const { section, } = seedRig("missing", "",);
    feHandler = () => jsonResponse({ version: "other", },);

    rigPage.attachRigManifest("actor-1",);
    await pickerOnSelect!({ id: "asset-9", filename: "rig.json", },);

    expect(fetchCalls.map((c,) => c.url),).toEqual(["/api/v1/assets/asset-9/raw",],);
    expect(section.dataset["rigManifestAssetId"],).toBe("",);
    expect(toastCalls,).toEqual([{
      type: "error",
      message: "Selected asset is not a rig-manifest/v1 JSON manifest.",
    },],);
  });

  test("attachRigManifest surfaces the server error when the PUT fails", async () => {
    await import("./characters-edit-form");
    const { section, } = seedRig("missing", "",);
    feHandler = (url, opts,) => {
      if (url.endsWith("/raw",)) { return jsonResponse({ version: "rig-manifest/v1", },); }
      if (opts?.method === "PUT") { return jsonResponse({ message: "asset is not a manifest", }, 400,); }

      return jsonResponse({}, 404,);
    };

    rigPage.attachRigManifest("actor-1",);
    await pickerOnSelect!({ id: "asset-9", filename: "rig.json", },);

    expect(section.dataset["rigManifestAssetId"],).toBe("",);
    expect(toastCalls,).toEqual([{ type: "error", message: "asset is not a manifest", },],);
  });

  test("attachRigManifest reports a probe network failure", async () => {
    await import("./characters-edit-form");
    seedRig("missing", "",);
    feHandler = () => {
      throw new Error("offline",);
    };

    rigPage.attachRigManifest("actor-1",);
    await pickerOnSelect!({ id: "asset-9", filename: "rig.json", },);

    expect(toastCalls,).toEqual([{ type: "error", message: "offline", },],);
  });

  test("detachRigManifest clears state, disables actions, and hides the canvas", async () => {
    await import("./characters-edit-form");
    const { section, btn, } = seedRig("ok", "m1",);
    feHandler = () => jsonResponse({},);

    await rigPage.detachRigManifest("actor-1",);

    expect(fetchCalls[0]?.opts?.method,).toBe("DELETE",);
    expect(section.dataset["rigManifestAssetId"],).toBe("",);
    expect(section.dataset["rigStatus"],).toBe("missing",);
    expect(btn.disabled,).toBe(true,);
    expect(els.get("char-rig-status",)!.textContent,).toBe("Manifest: None",);
    expect(canvas.clearRects,).toBe(1,);
    expect(canvas.style["display"],).toBe("none",);
    expect(toastCalls,).toEqual([{ type: "success", message: "Rig manifest detached", },],);
  });

  test("detachRigManifest keeps state when the DELETE fails", async () => {
    await import("./characters-edit-form");
    const { section, } = seedRig("ok", "m1",);
    feHandler = () => jsonResponse({ message: "nope", }, 500,);

    await rigPage.detachRigManifest("actor-1",);

    expect(section.dataset["rigManifestAssetId"],).toBe("m1",);
    expect(section.dataset["rigStatus"],).toBe("ok",);
    expect(toastCalls,).toEqual([{ type: "error", message: "nope", },],);
  });

  test("useRigAsAvatar uploads the composed canvas and points the avatar at it", async () => {
    await import("./characters-edit-form");
    seedRig("ok", "m1",);
    feHandler = (url, opts,) => {
      if (url === "/api/v1/actors/actor-1/rig") { return jsonResponse(RIG_OK,); }
      if (url === "/api/v1/assets" && opts?.method === "POST") { return jsonResponse({ id: "up-1", },); }

      return jsonResponse({}, 404,);
    };

    await rigPage.useRigAsAvatar("actor-1",);

    expect(els.get("char-avatar-id",)!.value,).toBe("up-1",);
    expect(els.get("avatar-preview",)!.innerHTML,).toContain("/api/v1/assets/up-1/thumb",);
    const upload = fetchCalls.find((c,) => c.url === "/api/v1/assets")!;
    const body = upload.opts!.body as FormData;
    expect(body instanceof FormData,).toBe(true,);
    expect((body.get("file",) as File).name,).toBe("rig-avatar-actor-1.png",);
    expect(toastCalls,).toEqual([{ type: "success", message: "Composed avatar ready (save character to apply)", },],);
  });

  test("useRigAsAvatar blocks without a ready rig and makes no fetch", async () => {
    await import("./characters-edit-form");
    seedRig("missing", "",);

    await rigPage.useRigAsAvatar("actor-1",);

    expect(fetchCalls,).toEqual([],);
    expect(toastCalls,).toEqual([{ type: "error", message: "Attach a valid rig manifest first.", },],);
  });

  test("saveRigAsEmotionAvatar uploads, creates the variant, and dispatches refresh", async () => {
    await import("./characters-edit-form");
    seedRig("ok", "m1",);
    els.set("char-rig-emotion", makeEl("happy",),);
    feHandler = (url, opts,) => {
      if (url === "/api/v1/actors/actor-1/rig") { return jsonResponse(RIG_OK,); }
      if (url === "/api/v1/assets" && opts?.method === "POST") { return jsonResponse({ id: "up-2", },); }
      if (url === "/api/v1/actors/actor-1/avatars" && opts?.method === "POST") { return jsonResponse({},); }

      return jsonResponse({}, 404,);
    };

    await rigPage.saveRigAsEmotionAvatar("actor-1",);

    const upload = fetchCalls.find((c,) => c.url === "/api/v1/assets")!;
    expect(((upload.opts!.body as FormData).get("file",) as File).name,).toBe("rig-emotion-actor-1-happy.png",);
    const create = fetchCalls.find((c,) => c.url === "/api/v1/actors/actor-1/avatars")!;
    expect(JSON.parse(create.opts!.body as string,),).toEqual({ image_url: "up-2", emotion: "happy", },);
    expect(refreshEvents,).toHaveLength(1,);
    expect(refreshEvents[0]?.type,).toBe("emotion-avatars:refresh",);
    expect(refreshEvents[0]?.detail,).toEqual({ actorId: "actor-1", },);
    expect(toastCalls,).toEqual([{ type: "success", message: "Emotion avatar saved (happy).", },],);
  });

  test("saveRigAsEmotionAvatar stops when the composed upload fails", async () => {
    await import("./characters-edit-form");
    seedRig("ok", "m1",);
    els.set("char-rig-emotion", makeEl("happy",),);
    feHandler = (url,) => {
      if (url === "/api/v1/actors/actor-1/rig") { return jsonResponse(RIG_OK,); }
      if (url === "/api/v1/assets") { return jsonResponse({}, 500,); }

      return jsonResponse({}, 404,);
    };

    await rigPage.saveRigAsEmotionAvatar("actor-1",);

    expect(fetchCalls.some((c,) => c.url.endsWith("/avatars",)),).toBe(false,);
    expect(toastCalls,).toEqual([{ type: "error", message: "Failed to upload composed avatar", },],);
  });

  test("downloadRigPng clicks a sanitized download anchor with the composed blob", async () => {
    await import("./characters-edit-form");
    seedRig("ok", "m1",);
    rigGetHandler(RIG_OK,);

    await rigPage.downloadRigPng("actor 1",);

    expect(anchor.clicked,).toBe(true,);
    expect(anchor.removed,).toBe(true,);
    expect(anchor.download,).toBe("rig-avatar-actor-1.png",);
    expect(anchor.href.startsWith("blob:",),).toBe(true,);
    expect(appendedNodes,).toHaveLength(1,);
    expect(toastCalls,).toEqual([{ type: "success", message: "Rig PNG downloaded", },],);
  });

  test("downloadRigPng blocks without a ready rig and makes no fetch", async () => {
    await import("./characters-edit-form");
    seedRig("missing", "",);

    await rigPage.downloadRigPng("actor-1",);

    expect(fetchCalls,).toEqual([],);
    expect(anchor.clicked,).toBe(false,);
    expect(toastCalls,).toEqual([{ type: "error", message: "Attach a valid rig manifest first.", },],);
  });
},);
