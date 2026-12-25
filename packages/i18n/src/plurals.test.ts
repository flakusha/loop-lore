// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the CLDR plural-node discriminator shared by the server
 * translator and the browser i18n runtime.
 *
 * Resource contract: pure functions only — no DB, no files, no ports, no
 * global state.
 */
import { describe, expect, test, } from "bun:test";
import { isPluralNode, } from "./plurals";

describe("isPluralNode", () => {
  test("accepts a node whose keys are all CLDR categories and values are strings", () => {
    expect(isPluralNode({ one: "1 item", other: "%n items", },),).toBe(true,);
    expect(isPluralNode({ zero: "nic", one: "1", few: "few", many: "many", other: "oth", },),).toBe(true,);
    expect(isPluralNode({ other: "always", },),).toBe(true,);
  });

  test("rejects a node without the required `other` fallback", () => {
    expect(isPluralNode({ one: "1 item", few: "few items", },),).toBe(false,);
    expect(isPluralNode({ zero: "nic", },),).toBe(false,);
  });

  test("rejects an empty node", () => {
    expect(isPluralNode({},),).toBe(false,);
  });

  test("rejects nodes mixing category keys with plain subtree keys", () => {
    // A plain enumeration containing `other` must stay a normal subtree.
    expect(isPluralNode({ other: "Other", items: "Items", },),).toBe(false,);
    expect(isPluralNode({ one: "1", draft: "Draft", },),).toBe(false,);
  });

  test("rejects nodes with non-string variants", () => {
    expect(isPluralNode({ one: "1 item", other: 5, } as never,),).toBe(false,);
    expect(isPluralNode({ other: { one: "nested", }, } as never,),).toBe(false,);
    expect(isPluralNode({ other: null, } as never,),).toBe(false,);
  });

  test("rejects non-object input", () => {
    expect(isPluralNode("en" as never,),).toBe(false,);
    expect(isPluralNode(42 as never,),).toBe(false,);
    expect(isPluralNode(null as never,),).toBe(false,);
    expect(isPluralNode(undefined as never,),).toBe(false,);
    expect(isPluralNode(["one", "other",] as never,),).toBe(false,);
  });
});
