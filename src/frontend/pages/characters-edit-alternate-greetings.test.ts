// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, test, } from "bun:test";

class FakeEl {
  tagName = "div";
  className = "";
  textContent = "";
  title = "";
  type = "";
  value = "";
  disabled = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  parentElement: FakeEl | null = null;
  children: FakeEl[] = [];
  private listeners: Record<string, ((event: { target: FakeEl },) => void)[]> = {};
  classList = { contains: (name: string,) => this.className.split(/\s+/,).includes(name,), };
  setAttribute() {}
  append(...nodes: FakeEl[]) {
    for (const node of nodes) { this.appendChild(node,); }
  }
  appendChild(node: FakeEl,) {
    node.parentElement = this;
    this.children.push(node,);
    return node;
  }
  insertBefore(node: FakeEl, ref: FakeEl,) {
    node.remove();
    const index = this.children.indexOf(ref,);
    if (index >= 0) { this.children.splice(index, 0, node,); }
    node.parentElement = this;
    return node;
  }
  remove() {
    if (!this.parentElement) { return; }
    this.parentElement.children = this.parentElement.children.filter((child,) => child !== this);
    this.parentElement = null;
  }
  get previousElementSibling(): FakeEl | null {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this,) - 1] ?? null;
  }
  get nextElementSibling(): FakeEl | null {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this,) + 1] ?? null;
  }
  addEventListener(type: string, listener: (event: { target: FakeEl },) => void,) {
    (this.listeners[type] ??= []).push(listener,);
  }
  dispatchClick(target: FakeEl = this,) {
    for (const listener of this.listeners["click"] ?? []) { listener({ target, },); }
  }
  closest(selector: string,): FakeEl | null {
    let node: FakeEl | null = this;
    while (node) {
      if (selector === "button" && node.tagName === "button") { return node; }
      if (selector === ".alt-greeting-row" && node.classList.contains("alt-greeting-row",)) { return node; }
      node = node.parentElement;
    }

    return null;
  }
  querySelectorAll(selector: string,): FakeEl[] {
    const hits: FakeEl[] = [];
    for (const child of this.children) {
      if (selector === ".alt-greeting-row" && child.classList.contains("alt-greeting-row",)) { hits.push(child,); }
      if (selector === ".alt-greeting-input" && child.classList.contains("alt-greeting-input",)) { hits.push(child,); }
      hits.push(...child.querySelectorAll(selector,),);
    }

    return hits;
  }
}

const originalDocument = globalThis.document;
let list: FakeEl;
let addButton: FakeEl;

function setup() {
  list = new FakeEl();
  addButton = new FakeEl();
  addButton.tagName = "button";
  const document = {
    querySelector: (selector: string,) => {
      if (selector === "#edit-alt-greeting-rows") { return list; }
      if (selector === "#edit-add-alt-greeting") { return addButton; }
      return null;
    },
    querySelectorAll: (selector: string,) => list.querySelectorAll(selector,),
    createElement: (tag: string,) => {
      const node = new FakeEl();
      node.tagName = tag;
      return node;
    },
  };

  globalThis.document = document as unknown as Document;
}

afterEach(() => {
  globalThis.document = originalDocument;
},);

test("adds, reorders, deletes and reads alternate greetings in DOM order", async () => {
  setup();
  const mod = await import("./characters-edit-alternate-greetings");
  mod.initAlternateGreetings();
  expect(addButton.disabled,).toBe(false,);

  addButton.dispatchClick();
  expect(list.children.length,).toBe(1,);
  const firstRow = list.children[0]!;
  const input = firstRow.children[0]!;
  input.value = "First greeting";

  addButton.dispatchClick();
  expect(list.children.length,).toBe(2,);
  const secondRow = list.children[1]!;
  secondRow.children[0]!.value = "Second greeting";
  expect(mod.readAlternateGreetings(),).toEqual(["First greeting", "Second greeting",],);

  // Move the first row down, then back up.
  list.dispatchClick(firstRow.children[1]!.children[1]!,);
  expect(list.children[0],).toBe(secondRow,);
  expect(list.children[1],).toBe(firstRow,);
  list.dispatchClick(firstRow.children[1]!.children[0]!,);
  expect(list.children[0],).toBe(firstRow,);

  // Delete the first row; disabled state tracks the row count.
  list.dispatchClick(firstRow.children[1]!.children[2]!,);
  expect(list.children.length,).toBe(1,);
  expect(mod.readAlternateGreetings(),).toEqual(["Second greeting",],);
});
