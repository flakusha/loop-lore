// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared text-toolbar factory — enhance/undo/preview against a host
 * textarea resolved by CSS selector; missing targets disable silently.
 */
import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { textToolbar, } from "./text-toolbar";

import type { ApiFetchMock, } from "../tests/test-types";

const globals = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  document: { querySelector: (sel: string,) => unknown };
};

const originalFetch = globals.apiFetch;
const originalQuerySelector = globals.document.querySelector;

interface FakeTextarea {
  value: string;
  style: Record<string, string>;
  selectionStart?: number;
  selectionEnd?: number;
  dispatchEvent: (event: Event,) => boolean;
}

let textarea: FakeTextarea;
let dispatched: { event: string; detail: unknown }[];
let inputEvents: string[];

/** Minimal textarea twin for the selector-resolved target. */
function makeTextarea(value: string,): FakeTextarea {
  return {
    value,
    style: {},
    dispatchEvent: (event,) => {
      inputEvents.push(event.type,);
      return true;
    },
  };
}

beforeEach(() => {
  textarea = makeTextarea("rough draft",);
  dispatched = [];
  inputEvents = [];
  globals.document.querySelector = (sel: string,) => sel === "#tt-test" ? textarea : null;

  globals.apiFetch = () => Promise.resolve(Response.json({ data: { content: "polished", }, },),);
},);

afterEach(() => {
  globals.apiFetch = originalFetch;
  globals.document.querySelector = originalQuerySelector;
},);

function mount(target = "#tt-test",) {
  const toolbar = textToolbar({ target, },);
  toolbar.$dispatch = (event, detail,) => {
    dispatched.push({ event, detail, },);
  };

  toolbar.init();
  return toolbar;
}

describe("textToolbar", () => {
  test("enhance previews: value untouched until accept applies it", async () => {
    const toolbar = mount();
    await toolbar.enhance("wording",);

    expect(toolbar.confirmOpen,).toBe(true,);
    expect(toolbar.confirmKind,).toBe("enhance",);
    expect(toolbar.pendingBefore,).toBe("rough draft",);
    expect(toolbar.pendingAfter,).toBe("polished",);
    expect(textarea.value,).toBe("rough draft",);
    expect(toolbar.undoDepth,).toBe(0,);

    toolbar.acceptConfirm();

    expect(textarea.value,).toBe("polished",);
    expect(toolbar.confirmOpen,).toBe(false,);
    expect(toolbar.undoDepth,).toBe(1,);
    // x-model surfaces only sync on a real input event.
    expect(inputEvents,).toEqual(["input",],);
    expect(dispatched.at(-1,),).toEqual({
      event: "show-toast",
      detail: { type: "success", message: "Prompt improved", },
    },);
  });

  test("reject leaves the field byte-identical and pushes no undo", async () => {
    const toolbar = mount();
    await toolbar.enhance("wording",);
    toolbar.rejectConfirm();

    expect(textarea.value,).toBe("rough draft",);
    expect(toolbar.confirmOpen,).toBe(false,);
    expect(toolbar.pendingAfter,).toBe("",);
    expect(toolbar.undoDepth,).toBe(0,);
    expect(inputEvents,).toEqual([],);
  });

  test("undo after accept restores the pre-preview value", async () => {
    const toolbar = mount();
    await toolbar.enhance("wording",);
    toolbar.acceptConfirm();
    toolbar.undo();

    expect(textarea.value,).toBe("rough draft",);
    expect(toolbar.undoDepth,).toBe(0,);
  });

  test("selection-scoped enhance splices only the selected range", async () => {
    textarea.value = "hello rough world";
    textarea.selectionStart = 6;
    textarea.selectionEnd = 11;
    const toolbar = mount();
    await toolbar.enhance("wording",);

    expect(toolbar.pendingBefore,).toBe("hello rough world",);
    toolbar.acceptConfirm();
    expect(textarea.value,).toBe("hello polished world",);
  });

  test("stale selection after field shrinks: accept is a no-op", async () => {
    textarea.value = "hello rough world";
    textarea.selectionStart = 6;
    textarea.selectionEnd = 11;
    const toolbar = mount();
    await toolbar.enhance("wording",);
    textarea.value = "hi";
    toolbar.acceptConfirm();
    expect(textarea.value,).toBe("hi",);
    expect(toolbar.confirmOpen,).toBe(false,);
    expect(toolbar.undoDepth,).toBe(0,);
    expect(inputEvents,).toEqual([],);
  });

  test("review renders a profile without touching the field", async () => {
    globals.apiFetch = () =>
      Promise.resolve(Response.json({
        data: {
          analysis: {
            intent: "narration",
            clarity: 0.4,
            issues: ["vague opening",],
            suggestions: ["name the setting",],
            confidence: 0.9,
          },
        },
      },),);

    const toolbar = mount();
    await toolbar.review();

    expect(toolbar.confirmOpen,).toBe(true,);
    expect(toolbar.confirmKind,).toBe("review",);
    expect(toolbar.reviewProfile?.issues,).toEqual(["vague opening",],);
    expect(toolbar.reviewProfile?.suggestions,).toEqual(["name the setting",],);
    expect(textarea.value,).toBe("rough draft",);

    toolbar.closeConfirm();
    expect(toolbar.confirmOpen,).toBe(false,);
    expect(toolbar.reviewProfile,).toBeNull();
  });

  test("enhance failure surfaces in the modal, field untouched", async () => {
    globals.apiFetch = () =>
      Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: { message: "boom", }, },),);

    const toolbar = mount();
    await toolbar.enhance("wording",);

    expect(toolbar.confirmOpen,).toBe(true,);
    expect(toolbar.confirmError,).toBe("boom",);
    expect(toolbar.pendingAfter,).toBe("",);
    expect(textarea.value,).toBe("rough draft",);
  });

  test("togglePreview snapshots the current text as html", () => {
    const toolbar = mount();
    toolbar.togglePreview();

    expect(toolbar.showPreview,).toBe(true,);
    expect(toolbar.previewHtml,).toBe("rough draft",);
  });

  test("missing target disables without throwing", async () => {
    const toolbar = mount("#tt-missing",);
    expect(toolbar.disabled,).toBe(true,);

    let threw = false;
    try {
      toolbar.togglePreview();
      await toolbar.enhance("wording",);
    } catch {
      threw = true;
    }

    expect(threw,).toBe(false,);
    expect(textarea.value,).toBe("rough draft",);
  });
});

describe("text-toolbar template — the markdown preview is bound", () => {
  const html = readFileSync(join(import.meta.dir, "..", "..", "components", "text-toolbar.html",), "utf8",);

  test("the template binds the html the toolbar computes", () => {
    expect(html,).toContain('x-html="previewHtml"',);
    expect(html,).toContain('x-show="showPreview',);
  });

  test("the confirm modal pairs x-show with the open class and wires rows", () => {
    expect(html,).toContain('x-show="confirmOpen"',);
    expect(html,).toContain(':class="{ open: confirmOpen }"',);
    expect(html,).toContain("@keydown.escape.window",);
    expect(html,).toContain("text-toolbar-confirm-accept",);
    expect(html,).toContain("text-toolbar-confirm-reject",);
    expect(html,).toContain("text-toolbar-review",);
    expect(html,).toContain("review()",);
  });
});
