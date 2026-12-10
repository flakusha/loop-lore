// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the new-chat picker's greeting options.
 * The helper is pure (no DOM), so these need no harness or module mocks.
 * Resource contract: fixtures are read-only module consts shared by value;
 * no test owns mutable state, globals, ports, or files, and the helper never
 * mutates its input — safe under any parallel/ordering mode.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { greetingOptions, renderSelected, } from "./selection";
import { createCtx, type NewChatCtx, } from "./state";

describe("greetingOptions", () => {
  const actor = (alternate_greetings: string | null,) => ({ id: "c1", alternate_greetings, });

  test("no selected character hides the picker", () => {
    expect(greetingOptions([],),).toEqual([],);
  });

  test("a character with no greetings hides the picker", () => {
    expect(greetingOptions([actor(null,),],),).toEqual([],);
    expect(greetingOptions([actor("[]",),],),).toEqual([],);
  });

  test("one greeting yields a default option plus the alternate", () => {
    expect(greetingOptions([actor('["Hi!"]',),],),).toEqual([
      { value: "", label: "Default greeting", },
      { value: "0", label: "Alternate greeting 1", },
    ],);
  });

  test("multiple greetings yield one indexed option each", () => {
    expect(greetingOptions([actor('["Hi!","Hello!","Hey!"]',),],),).toEqual([
      { value: "", label: "Default greeting", },
      { value: "0", label: "Alternate greeting 1", },
      { value: "1", label: "Alternate greeting 2", },
      { value: "2", label: "Alternate greeting 3", },
    ],);
  });

  test("multiple selected characters hide the picker", () => {
    expect(greetingOptions([actor('["Hi!"]',), actor('["Hey!"]',),],),).toEqual([],);
  });

  test("switching the selected character rebuilds its options", () => {
    const first = greetingOptions([actor('["Alpha one","Alpha two"]',),],);
    const second = greetingOptions([actor('["Beta only"]',),],);
    expect(first.map((option,) => option.label),).toEqual([
      "Default greeting",
      "Alternate greeting 1",
      "Alternate greeting 2",
    ],);

    expect(second.map((option,) => option.label),).toEqual(["Default greeting", "Alternate greeting 1",],);
  });
});

/**
 * Unit tests for renderSelected. A minimal fake DOM is enough: the chips use
 * only createElement/appendChild/removeChild/dataset/addEventListener.
 */
class FakeNode {
  textContent = "";
  innerHTML = "";
  type = "";
  className = "";
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeNode[] = [];
  private listeners: Record<string, Array<() => void>> = {};

  appendChild(node: FakeNode,): FakeNode {
    this.children.push(node,);
    return node;
  }

  removeChild(node: FakeNode,): FakeNode {
    this.children = this.children.filter((child,) => child !== node);
    return node;
  }

  get firstChild(): FakeNode | null {
    return this.children[0] ?? null;
  }

  addEventListener(type: string, fn: () => void,): void {
    if (!this.listeners[type]) { this.listeners[type] = []; }
    this.listeners[type]!.push(fn,);
  }

  click(): void {
    for (const fn of this.listeners["click"] ?? []) { fn(); }
  }
}

const host = globalThis as unknown as { document?: unknown; removeParticipant?: unknown };
const originalDocument = host.document;

let ctx: NewChatCtx;
let selectedEl: FakeNode;

beforeEach(() => {
  selectedEl = new FakeNode();
  host.document = { createElement: () => new FakeNode(), };
  ctx = createCtx();
  ctx.selectedEl = selectedEl as unknown as HTMLElement;
},);

afterEach(() => {
  host.document = originalDocument;
  delete host.removeParticipant;
},);

describe("renderSelected", () => {
  test("renders one chip per selected actor with a static remove button", () => {
    ctx.selected = [
      { id: "c1", display_name: "Ada", },
      { id: "c2", name: "Bo", },
    ];

    renderSelected(ctx,);

    expect(selectedEl.children.length,).toBe(2,);

    const first = selectedEl.children[0]!;
    const second = selectedEl.children[1]!;
    expect(first.textContent,).toBe("Ada",);
    expect(second.textContent,).toBe("Bo",);

    const btn = first.children[0]!;
    expect(btn.dataset["id"],).toBe("c1",);
    expect(btn.innerHTML,).toBe("&times;",);
  });

  test("clicking the remove button calls removeParticipant with the actor id", () => {
    ctx.selected = [{ id: "c1", display_name: "Ada", },];
    const removed: string[] = [];
    host.removeParticipant = (id: string,): void => {
      removed.push(id,);
    };

    renderSelected(ctx,);
    selectedEl.children[0]!.children[0]!.click();

    expect(removed,).toEqual(["c1",],);
  });

  test("does nothing when selectedEl is null", () => {
    ctx.selectedEl = null;
    ctx.selected = [{ id: "c1", display_name: "Ada", },];

    expect(() => renderSelected(ctx,)).not.toThrow();
  });

  test("re-rendering clears previously rendered chips", () => {
    ctx.selected = [{ id: "c1", display_name: "Ada", },];
    renderSelected(ctx,);
    expect(selectedEl.children.length,).toBe(1,);

    ctx.selected = [];
    renderSelected(ctx,);
    expect(selectedEl.children.length,).toBe(0,);
  });
});
