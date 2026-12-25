// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for frontend/vn/choice-cards-render.ts — choice card DOM rendering.
 *
 * Stubs globalThis.document with a minimal fake (gallery-upload.test.ts
 * convention) sufficient for renderChoiceCards' DOM surface.
 */
import { afterAll, describe, expect, test, } from "bun:test";
import { t, } from "../alpine/i18n";
import { announceChoice, focusInsideContainer, renderChoiceCards, restoreCardFocus, } from "./choice-cards-render";

// ── Fake DOM ────────────────────────────────────────────────────────────────

interface FakeEl {
  tagName: string;
  className: string;
  type: string;
  disabled: boolean;
  textContent: string;
  value: string;
  attrs: Record<string, string>;
  children: FakeEl[];
  listeners: Record<string, Array<(event?: unknown,) => void>>;
  tabIndex: number;
  focusCalls: number;
  contains(other: FakeEl,): boolean;
  focus(): void;
  append(...els: FakeEl[]): void;
  replaceChildren(): void;
  addEventListener(type: string, fn: (event?: unknown,) => void,): void;
  setAttribute(name: string, value: string,): void;
}

/** */
function makeEl(tag: string,): FakeEl {
  const el: FakeEl = {
    tagName: tag.toUpperCase(),
    className: "",
    type: "",
    disabled: false,
    textContent: "",
    value: "",
    attrs: {},
    children: [],
    listeners: {},
    tabIndex: 0,
    focusCalls: 0,
    contains(other: FakeEl,) {
      return el.children.includes(other,);
    },
    focus() {
      el.focusCalls += 1;
    },
    append(...els: FakeEl[]) {
      el.children.push(...els,);
    },
    replaceChildren() {
      el.children.length = 0;
    },
    addEventListener(type, fn,) {
      (el.listeners[type] ??= []).push(fn,);
    },
    setAttribute(name, value,) {
      el.attrs[name] = value;
    },
  };

  return el;
}

// Module-scope global write must be handed back in afterAll — later files in
// the shared bun:test process need the load-time DOM surface.
const originalDocument = (globalThis as { document?: unknown }).document;
const body = makeEl("body",);
(globalThis as unknown as { document: unknown }).document = {
  createElement: (tag: string,) => makeEl(tag,),
  // Superset of tests/setup-globals.ts: real modules (e.g. alpine/htmx.ts)
  // re-evaluate mid-process and touch these.
  addEventListener: () => {},
  dispatchEvent: () => true,
  querySelector: () => null,
  body,
};

afterAll(() => {
  (globalThis as unknown as { document: unknown }).document = originalDocument;
},);

// ── Fixture builder (test seam) ─────────────────────────────────────────────

/** */
function choice(overrides: Record<string, unknown> = {},): Record<string, unknown> {
  return { id: "c1", text: "Go left", label: undefined, description: null, ...overrides, };
}

/** Labels of each card, via the label span. */
function cardLabels(list: FakeEl[],): string[] {
  return list.map((c,) => c.children[0]?.textContent ?? "");
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("renderChoiceCards", () => {
  test("null container is a no-op", () => {
    renderChoiceCards(null as unknown as HTMLElement, [], () => {},);
  });

  test("empty choices renders an empty choice list", () => {
    const container = makeEl("div",);
    renderChoiceCards(container as unknown as HTMLElement, [], () => {},);
    expect(container.children.length,).toBe(1,);
    expect(container.children[0]!.className,).toBe("vn-choice-list",);
    expect(container.children[0]!.children.length,).toBe(0,);
  });

  test("renders available cards first, then selected; label falls back to text", () => {
    const container = makeEl("div",);
    const choices = [
      choice({ id: "sel", text: "Stay put", selected: true, },),
      choice({ id: "av", text: "Go left", },),
      choice({ id: "lb", label: "Custom label", text: "raw text", },),
    ] as never;

    renderChoiceCards(container as unknown as HTMLElement, choices, () => {},);
    const cards = container.children[0]!.children;
    expect(cardLabels(cards,),).toEqual(["Go left", "Custom label", "Stay put",],);
    expect(cards[0]!.className,).toBe("vn-choice-card",);
    expect(cards[2]!.className,).toBe("vn-choice-card vn-choice-card--selected",);
  });

  test("selected cards are disabled with aria-pressed; available are clickable buttons", () => {
    const container = makeEl("div",);
    const calls: string[] = [];
    const choices = [
      choice({ id: "sel", text: "Stay put", selected: true, },),
      choice({ id: "av", text: "Go left", },),
    ] as never;

    renderChoiceCards(container as unknown as HTMLElement, choices, (id,) => calls.push(id,),);
    const [available, selected,] = container.children[0]!.children;
    expect(available!.type,).toBe("button",);
    expect(available!.disabled,).toBe(false,);
    expect(selected!.disabled,).toBe(true,);
    expect(selected!.attrs["aria-pressed"],).toBe("true",);
    // Selected card must not trigger onSelect.
    expect(selected!.listeners["click"],).toBeUndefined();
    available!.listeners["click"]![0]!();
    expect(calls,).toEqual(["av",],);
  });

  test("re-render restores focus to the first enabled card", () => {
    const container = makeEl("div",);
    const stale = makeEl("button",);
    container.children.push(stale,);
    const doc = document as unknown as { activeElement?: FakeEl };
    doc.activeElement = stale;

    renderChoiceCards(container as unknown as HTMLElement, [
      choice({ id: "sel", text: "Stay", selected: true, },),
      choice({ id: "av", text: "Go left", },),
    ] as never, () => {},);

    expect(container.children[0]!.children[0]!.focusCalls,).toBe(1,);
    expect(stale.focusCalls,).toBe(0,);
    delete doc.activeElement;
  });

  test("re-render focuses the container when no card is enabled", () => {
    const container = makeEl("div",);
    const stale = makeEl("button",);
    container.children.push(stale,);
    const doc = document as unknown as { activeElement?: FakeEl };
    doc.activeElement = stale;

    renderChoiceCards(container as unknown as HTMLElement, [
      choice({ id: "sel", text: "Stay", selected: true, },),
    ] as never, () => {},);

    expect(container.tabIndex,).toBe(-1,);
    expect(container.focusCalls,).toBe(1,);
    delete doc.activeElement;
  });

  test("one polite live node persists and announces selected/skipped/failed", () => {
    const node = announceChoice("selected", "Go left",);
    const fake = node as unknown as FakeEl;
    expect(fake.className,).toBe("sr-only",);
    expect(fake.attrs["aria-live"],).toBe("polite",);
    expect(fake.attrs["aria-atomic"],).toBe("true",);
    expect(fake.textContent,).toContain("Go left",);

    const container = makeEl("div",);
    renderChoiceCards(container as unknown as HTMLElement, [], () => {},);
    expect(body.children.includes(fake,),).toBe(true,);

    expect(announceChoice("skipped",),).toBe(node,);
    expect(fake.textContent,).toBe(t("common.skip",),);
    expect(announceChoice("failed",),).toBe(node,);
    expect(fake.textContent,).toBe(t("toasts.failed",),);
  });

  test("description span rendered only when present", () => {
    const container = makeEl("div",);
    const choices = [
      choice({ id: "a", text: "A", description: "A narrow path", },),
      choice({ id: "b", text: "B", description: null, },),
    ] as never;

    renderChoiceCards(container as unknown as HTMLElement, choices, () => {},);
    const [withDesc, withoutDesc,] = container.children[0]!.children;
    expect(withDesc!.children.length,).toBe(2,);
    expect(withDesc!.children[1]!.className,).toBe("vn-choice-card__desc",);
    expect(withDesc!.children[1]!.textContent,).toBe("A narrow path",);
    expect(withoutDesc!.children.length,).toBe(1,);
  });

  test("re-render clears previous cards", () => {
    const container = makeEl("div",);
    const el = container as unknown as HTMLElement;
    renderChoiceCards(el, [choice({ id: "a", },),] as never, () => {},);
    renderChoiceCards(el, [choice({ id: "b", },), choice({ id: "c", },),] as never, () => {},);
    expect(container.children.length,).toBe(1,);
    expect(cardLabels(container.children[0]!.children,),).toEqual(["Go left", "Go left",],);
  });

  // ── "Or type your own" affordance ─────────────────────────────────────────

  /** The custom-action form, rendered after the choice list. */
  function freeformForm(container: FakeEl,): FakeEl | undefined {
    return container.children.find((c,) => c.className === "vn-choice-freeform");
  }

  test("an available decision renders a type-your-own form", () => {
    const container = makeEl("div",);
    const choices = [choice({ id: "av", text: "Go left", },),] as never;
    renderChoiceCards(container as unknown as HTMLElement, choices, () => {}, undefined, () => {},);

    const form = freeformForm(container,)!;
    expect(form.children[0]!.tagName,).toBe("INPUT",);
    expect(form.children[0]!.attrs["aria-label"],).toBeTruthy();
    expect(form.children[1]!.tagName,).toBe("BUTTON",);
    expect(form.children[1]!.type,).toBe("submit",);
  });

  test("submitting reports the trimmed action and clears the input", () => {
    const container = makeEl("div",);
    const actions: string[] = [];
    const choices = [choice({ id: "av", text: "Go left", },),] as never;
    renderChoiceCards(
      container as unknown as HTMLElement,
      choices,
      () => {},
      undefined,
      (text,) => actions.push(text,),
    );

    const form = freeformForm(container,)!;
    const input = form.children[0]!;
    input.value = "  I climb the wall instead  ";
    form.listeners.submit![0]!({ preventDefault: () => {}, },);

    expect(actions,).toEqual(["I climb the wall instead",],);
    expect(input.value,).toBe("",);
  });

  test("a blank submit does not fire the callback", () => {
    const container = makeEl("div",);
    let calls = 0;
    const choices = [choice({ id: "av", text: "Go left", },),] as never;
    renderChoiceCards(
      container as unknown as HTMLElement,
      choices,
      () => {},
      undefined,
      () => {
        calls += 1;
      },
    );

    const form = freeformForm(container,)!;
    form.children[0]!.value = " ";
    form.listeners.submit![0]!({ preventDefault: () => {}, },);

    expect(calls,).toBe(0,);
  });

  test("no form once every choice is resolved", () => {
    const container = makeEl("div",);
    const choices = [choice({ id: "sel", text: "Stay put", selected: true, },),] as never;
    renderChoiceCards(container as unknown as HTMLElement, choices, () => {}, undefined, () => {},);

    expect(freeformForm(container,),).toBeUndefined();
  });

  test("no form when the caller supplied no custom-action handler", () => {
    const container = makeEl("div",);
    const choices = [choice({ id: "av", text: "Go left", },),] as never;
    renderChoiceCards(container as unknown as HTMLElement, choices, () => {},);

    expect(freeformForm(container,),).toBeUndefined();
  });

  test("typed markup is never turned into elements", () => {
    const container = makeEl("div",);
    let typed = "";
    const choices = [choice({ id: "av", text: "Go left", },),] as never;
    renderChoiceCards(
      container as unknown as HTMLElement,
      choices,
      () => {},
      undefined,
      (text,) => {
        typed = text;
      },
    );

    const form = freeformForm(container,)!;
    form.children[0]!.value = "<script>alert(1)</script>";
    form.listeners.submit![0]!({ preventDefault: () => {}, },);

    expect(typed,).toBe("<script>alert(1)</script>",);
    expect(container.children.map((c,) => c.tagName),).not.toContain("SCRIPT",);
  });
});

describe("focusInsideContainer", () => {
  test("returns the focused element when it is inside the container", () => {
    const container = makeEl("div",);
    const card = makeEl("button",);
    container.append(card,);
    const doc = document as unknown as { activeElement?: FakeEl };
    doc.activeElement = card;
    try {
      expect(focusInsideContainer(container as unknown as HTMLElement,),).toBe(card as unknown as HTMLElement,);
    } finally {
      delete doc.activeElement;
    }
  });

  test("returns null when focus is outside the container", () => {
    const container = makeEl("div",);
    const doc = document as unknown as { activeElement?: FakeEl };
    doc.activeElement = makeEl("button",);
    try {
      expect(focusInsideContainer(container as unknown as HTMLElement,),).toBeNull();
    } finally {
      delete doc.activeElement;
    }
  });

  test("returns null when the DOM omits activeElement", () => {
    const container = makeEl("div",);
    expect(focusInsideContainer(container as unknown as HTMLElement,),).toBeNull();
  });
});

describe("restoreCardFocus", () => {
  test("no previous focus is a no-op", () => {
    const container = makeEl("div",);
    const first = makeEl("button",);
    restoreCardFocus(container as unknown as HTMLElement, null, first as unknown as HTMLElement,);
    expect(first.focusCalls,).toBe(0,);
    expect(container.focusCalls,).toBe(0,);
  });

  test("focuses the first enabled card when one remains", () => {
    const container = makeEl("div",);
    const previous = makeEl("button",);
    const first = makeEl("button",);
    restoreCardFocus(
      container as unknown as HTMLElement,
      previous as unknown as HTMLElement,
      first as unknown as HTMLElement,
    );

    expect(first.focusCalls,).toBe(1,);
    expect(container.focusCalls,).toBe(0,);
  });

  test("focuses the container when no card remains", () => {
    const container = makeEl("div",);
    const previous = makeEl("button",);
    restoreCardFocus(container as unknown as HTMLElement, previous as unknown as HTMLElement, null,);
    expect(container.tabIndex,).toBe(-1,);
    expect(container.focusCalls,).toBe(1,);
  });
});
