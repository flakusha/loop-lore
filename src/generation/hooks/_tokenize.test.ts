// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Whole-word tokenization for keyword-matching hooks. */
import { describe, expect, test, } from "bun:test";
import { tokenizeContent, } from "./_tokenize";

describe("tokenizeContent", () => {
  test("lowercases and splits on non-alphanumeric runs", () => {
    expect(tokenizeContent("Hello, WORLD! foo42 bar-baz",),).toEqual(["hello", "world", "foo42", "bar", "baz",],);
  });

  test("keeps whole words intact so substring keywords never match", () => {
    expect(tokenizeContent("unhappy excitement",),).toEqual(["unhappy", "excitement",],);
    expect(tokenizeContent("unhappy excitement",).includes("happy",),).toBe(false,);
  });

  test("drops empty tokens from leading/trailing separators", () => {
    expect(tokenizeContent("  ...hi there...  ",),).toEqual(["hi", "there",],);
    expect(tokenizeContent("",),).toEqual([],);
  });
});
