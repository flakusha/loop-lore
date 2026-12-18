// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { estimateTokens, } from "../../chat/token-utils";
import { chunkText, DEFAULT_MAX_CHUNK_CHARS, } from "./chunk";

const PARAGRAPHS = [
  "The quick brown fox jumps over the lazy dog. ".repeat(4,),
  "Pack my box with five dozen liquor jugs. ".repeat(4,),
  "How vexingly quick daft zebras jump! ".repeat(4,),
];

const LONG_TEXT = PARAGRAPHS.join("\n\n",).trimEnd();

describe("chunkText", () => {
  test("is deterministic", () => {
    const opts = { maxChars: 120, overlapChars: 30, };
    expect(chunkText(LONG_TEXT, opts,),).toEqual(chunkText(LONG_TEXT, opts,),);
  });

  test("respects the character ceiling", () => {
    for (const chunk of chunkText(LONG_TEXT, { maxChars: 120, },)) {
      expect(chunk.content.length,).toBeLessThanOrEqual(120,);
    }
  });

  test("keeps offsets exact and indexes sequential", () => {
    const chunks = chunkText(LONG_TEXT, { maxChars: 120, },);
    expect(chunks.length,).toBeGreaterThan(1,);
    chunks.forEach((chunk, position,) => {
      expect(chunk.index,).toBe(position,);
      expect(LONG_TEXT.slice(chunk.startOffset, chunk.endOffset,),).toBe(chunk.content,);
    },);
  });

  test("covers the whole text in order", () => {
    const chunks = chunkText(LONG_TEXT, { maxChars: 120, },);
    expect(chunks[0]!.startOffset,).toBe(0,);
    expect(chunks.at(-1,)!.endOffset,).toBe(LONG_TEXT.length,);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i]!.startOffset,).toBeGreaterThan(chunks[i - 1]!.startOffset,);
      expect(chunks[i]!.endOffset,).toBeGreaterThan(chunks[i - 1]!.endOffset,);
    }
  });

  test("overlaps consecutive windows", () => {
    const chunks = chunkText(LONG_TEXT, { maxChars: 120, overlapChars: 40, },);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i]!.startOffset,).toBeLessThan(chunks[i - 1]!.endOffset,);
    }
  });

  test("prefers word boundaries over a hard cut", () => {
    const [first,] = chunkText("one two three four five", { maxChars: 10, },);
    expect(first!.content,).toBe("one two",);
  });

  test("hard-cuts unbroken text", () => {
    const chunks = chunkText("abcdefghij", { maxChars: 5, overlapChars: 0, },);
    expect(chunks.map((chunk,) => chunk.content),).toEqual(["abcde", "fghij",],);
  });

  test("terminates when overlap exceeds the window", () => {
    const chunks = chunkText("abcdef", { maxChars: 3, overlapChars: 100, },);
    expect(chunks.map((chunk,) => chunk.content),).toEqual(["abc", "def",],);
  });

  test("returns nothing for blank input", () => {
    expect(chunkText("",),).toEqual([],);
    expect(chunkText("  \n\t ",),).toEqual([],);
  });

  test("uses the shared token estimator", () => {
    const [chunk,] = chunkText("a short sentence",);
    expect(chunk!.tokenEstimate,).toBe(estimateTokens(chunk!.content,),);
  });

  test("keeps short text as one chunk under the defaults", () => {
    const chunks = chunkText("short text",);
    expect(chunks,).toHaveLength(1,);
    expect(chunks[0]!.content,).toBe("short text",);
    expect(DEFAULT_MAX_CHUNK_CHARS,).toBeGreaterThan("short text".length,);
  });
});
