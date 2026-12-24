// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/characters/normalizers/shared.test.ts
//
// Unit tests for shared card-field narrowing helpers.

import { describe, expect, it, } from "bun:test";
import {
  buildLorebook,
  cardObject,
  cardOptionalText,
  cardText,
  cardTextList,
  extractEnvelope,
  normalizeLorebookEntry,
} from "./shared";

describe("cardText", () => {
  it("passes through real strings", () => {
    expect(cardText("hello",),).toBe("hello",);
    expect(cardText("",),).toBe("",);
  });

  it("falls back to empty string for non-strings", () => {
    expect(cardText(undefined,),).toBe("",);
    expect(cardText(null,),).toBe("",);
    expect(cardText(42,),).toBe("",);
    expect(cardText(["a",],),).toBe("",);
    expect(cardText({ text: "x", },),).toBe("",);
  });
});

describe("cardOptionalText", () => {
  it("passes through real strings", () => {
    expect(cardOptionalText("hi",),).toBe("hi",);
  });

  it("yields undefined for non-strings", () => {
    expect(cardOptionalText(undefined,),).toBeUndefined();
    expect(cardOptionalText(0,),).toBeUndefined();
    expect(cardOptionalText(false,),).toBeUndefined();
  });
});

describe("cardObject", () => {
  it("passes through plain objects", () => {
    const obj = { nested: "payload", };
    expect(cardObject(obj,),).toBe(obj,);
  });

  it("yields undefined for null, arrays, and primitives", () => {
    expect(cardObject(null,),).toBeUndefined();
    expect(cardObject(undefined,),).toBeUndefined();
    expect(cardObject([1, 2,],),).toBeUndefined();
    expect(cardObject("object-ish",),).toBeUndefined();
    expect(cardObject(3,),).toBeUndefined();
  });
});

describe("cardTextList", () => {
  it("passes through arrays of strings", () => {
    expect(cardTextList(["a", "b",],),).toEqual(["a", "b",],);
    expect(cardTextList([],),).toEqual([],);
  });

  it("filters non-string entries out of arrays", () => {
    expect(cardTextList(["keep", 1, null, "also",],),).toEqual(["keep", "also",],);
  });

  it("yields undefined for non-arrays", () => {
    expect(cardTextList(undefined,),).toBeUndefined();
    expect(cardTextList("a,b",),).toBeUndefined();
    expect(cardTextList({ 0: "a", },),).toBeUndefined();
  });
});

describe("extractEnvelope", () => {
  it("unwraps a plain-object data envelope", () => {
    const inner = { name: "Alice", desc: "A character", };
    const out = extractEnvelope({ data: inner, spec: "chara_card_v3", },);
    expect(out,).toBe(inner,);
    expect(out,).toEqual({ name: "Alice", desc: "A character", },);
  });

  it("passes flat card data through unchanged", () => {
    const flat = { name: "Bob", };
    expect(extractEnvelope(flat,),).toBe(flat,);
  });

  it("does not unwrap arrays or primitives in data", () => {
    const raw = { data: ["not a card",], };
    expect(extractEnvelope(raw,),).toBe(raw,);
    expect(extractEnvelope({ data: "text", },),).toEqual({ data: "text", },);
  });
});

describe("normalizeLorebookEntry", () => {
  it("applies defaults for every missing field", () => {
    expect(normalizeLorebookEntry({},),).toEqual({
      keys: [],
      content: "",
      enabled: true,
      insertion_order: 0,
      case_sensitive: false,
      name: "",
      priority: 0,
      id: 0,
      comment: undefined,
      selective: false,
      constant: false,
      position: "before_char",
      use_regex: undefined,
      extensions: undefined,
    },);
  });

  it("maps present values and rejects non-boolean/non-numeric overrides", () => {
    const extensions = { depth: 2, };
    expect(normalizeLorebookEntry({
      keys: ["alpha", 4, "beta",],
      content: 42,
      enabled: false,
      insertion_order: "3",
      case_sensitive: true,
      name: "Tavern",
      priority: 5,
      id: 9,
      comment: "note",
      selective: true,
      constant: true,
      position: "after_char",
      use_regex: false,
      extensions,
    },),).toEqual({
      keys: ["alpha", "beta",],
      content: "",
      enabled: false,
      insertion_order: 0,
      case_sensitive: true,
      name: "Tavern",
      priority: 5,
      id: 9,
      comment: "note",
      selective: true,
      constant: true,
      position: "after_char",
      use_regex: false,
      extensions,
    },);
  });

  it("falls back to before_char for unknown positions and true for non-boolean enabled", () => {
    const out = normalizeLorebookEntry({ enabled: "false", position: "somewhere", comment: 7, use_regex: true, },);
    expect(out.enabled,).toBe(true,);
    expect(out.position,).toBe("before_char",);
    expect(out.comment,).toBeUndefined();
    expect(out.use_regex,).toBe(true,);
  });
});

describe("buildLorebook", () => {
  it("returns empty metadata and no entries for an empty book", () => {
    expect(buildLorebook({},),).toEqual({
      name: undefined,
      description: undefined,
      scan_depth: undefined,
      token_budget: undefined,
      recursive_scanning: undefined,
      entries: [],
    },);
  });

  it("maps metadata and normalizes each entry, skipping non-objects", () => {
    expect(buildLorebook({
      name: "Book",
      description: "Lore",
      scan_depth: 4,
      token_budget: 200,
      recursive_scanning: true,
      entries: [
        { name: "e1", keys: ["k",], content: "c", enabled: false, insertion_order: 3, },
        "bad",
        null,
      ],
    },),).toEqual({
      name: "Book",
      description: "Lore",
      scan_depth: 4,
      token_budget: 200,
      recursive_scanning: true,
      entries: [
        {
          keys: ["k",],
          content: "c",
          enabled: false,
          insertion_order: 3,
          case_sensitive: false,
          name: "e1",
          priority: 0,
          id: 0,
          comment: undefined,
          selective: false,
          constant: false,
          position: "before_char",
          use_regex: undefined,
          extensions: undefined,
        },
        {
          keys: [],
          content: "",
          enabled: true,
          insertion_order: 0,
          case_sensitive: false,
          name: "",
          priority: 0,
          id: 0,
          comment: undefined,
          selective: false,
          constant: false,
          position: "before_char",
          use_regex: undefined,
          extensions: undefined,
        },
        {
          keys: [],
          content: "",
          enabled: true,
          insertion_order: 0,
          case_sensitive: false,
          name: "",
          priority: 0,
          id: 0,
          comment: undefined,
          selective: false,
          constant: false,
          position: "before_char",
          use_regex: undefined,
          extensions: undefined,
        },
      ],
    },);
  });
});
