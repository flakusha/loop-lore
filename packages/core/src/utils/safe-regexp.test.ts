// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { compileSafeRegExp, hasSafeShape, MAX_SAFE_PATTERN_LENGTH, } from "./safe-regexp";

describe("compileSafeRegExp", () => {
  test("compiles ordinary patterns", () => {
    const re = compileSafeRegExp("a+b", "i",);
    expect(re,).not.toBeNull();
    expect(re!.test("aaab",),).toBe(true,);
  });

  test("returns null for empty and over-length patterns", () => {
    expect(compileSafeRegExp("",),).toBeNull();
    expect(compileSafeRegExp("a".repeat(MAX_SAFE_PATTERN_LENGTH + 1,),),).toBeNull();
  });

  test("returns null for syntactically invalid patterns", () => {
    expect(compileSafeRegExp("a(",),).toBeNull();
    expect(compileSafeRegExp("[a",),).toBeNull();
  });

  test("rejects nested-quantifier catastrophic shapes", () => {
    expect(compileSafeRegExp("(a+)+",),).toBeNull();
    expect(compileSafeRegExp("(\\d+)*$",),).toBeNull();
    expect(compileSafeRegExp("(a*b)+c",),).toBeNull();
  });

  test("rejects empty alternation branch under group quantifier", () => {
    expect(compileSafeRegExp("(a|)+b",),).toBeNull();
  });

  test("allows safe groups and alternation", () => {
    expect(compileSafeRegExp("(abc)+",),).not.toBeNull();
    expect(compileSafeRegExp("(cat|dog)s?",),).not.toBeNull();
    expect(compileSafeRegExp("^(?:\\w{3,10})$",),).not.toBeNull();
  });

  test("rejects empty alternation branch nested in quantified group wrapper", () => {
    expect(compileSafeRegExp("((a|))+",),).toBeNull();
    expect(compileSafeRegExp("((a|))*",),).toBeNull();
  });

  test("allows unquantified group containing empty branch", () => {
    expect(compileSafeRegExp("((a|))",),).not.toBeNull();
  });

  test("escaped quantifiers are not treated as nested quantification", () => {
    expect(compileSafeRegExp("(a\\+)+",),).not.toBeNull();
  });

  test("caches stateless compiles with parity across flags, lengths, and null results", () => {
    expect(compileSafeRegExp("a+b", "i",),).toBe(compileSafeRegExp("a+b", "i",),);
    expect(compileSafeRegExp("a+b",),).not.toBe(compileSafeRegExp("a+b", "i",),);
    expect(compileSafeRegExp("a+b", "i", 2,),).toBeNull();
    expect(compileSafeRegExp("(a+)+",),).toBeNull();
    expect(compileSafeRegExp("a(",),).toBe(compileSafeRegExp("a(",),);
    // Stateful flags must get fresh instances (lastIndex isolation).
    expect(compileSafeRegExp("a", "g",),).not.toBe(compileSafeRegExp("a", "g",),);
  });

  test("bounds the cache so the oldest compiled pattern is evicted", () => {
    const first = compileSafeRegExp("first-pattern", "i",)!;
    for (let i = 0; i < 300; i++) { compileSafeRegExp(`p${i}`, "i",); }
    const last = compileSafeRegExp("p299", "i",)!;
    expect(compileSafeRegExp("p299", "i",),).toBe(last,);
    expect(compileSafeRegExp("first-pattern", "i",),).not.toBe(first,);
  });
});

describe("hasSafeShape", () => {
  test("flags quantified group with inner quantifier", () => {
    expect(hasSafeShape("(x{2,})+y",),).toBe(false,);
  });

  test("accepts unquantified group with inner quantifier", () => {
    expect(hasSafeShape("(a+)",),).toBe(true,);
  });
});
