// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { truncateWithEllipsis, } from "./text";

describe("truncateWithEllipsis", () => {
  test("returns a string at the limit unchanged", () => {
    expect(truncateWithEllipsis("abc", 3,),).toBe("abc",);
  });

  test("cuts to maxLen including the ellipsis", () => {
    expect(truncateWithEllipsis("abcd", 3,),).toBe("ab…",);
  });

  test("empty string stays empty at any limit", () => {
    expect(truncateWithEllipsis("", 0,),).toBe("",);
    expect(truncateWithEllipsis("", 5,),).toBe("",);
  });

  test("maxLen 0 or negative returns the empty string", () => {
    expect(truncateWithEllipsis("abc", 0,),).toBe("",);
    expect(truncateWithEllipsis("abc", -1,),).toBe("",);
    expect(truncateWithEllipsis("abc", -5,),).toBe("",);
  });

  test("maxLen 1 is just the ellipsis", () => {
    expect(truncateWithEllipsis("abc", 1,),).toBe("…",);
  });

  test("keeps multi-byte text intact when under the limit", () => {
    expect(truncateWithEllipsis("世界 🌍!", 6,),).toBe("世界 🌍!",);
  });

  test("truncates on whole code points, never splitting a surrogate pair", () => {
    // The cap counts UTF-16 units: a 2-unit budget cannot fit the 2-unit
    // emoji, so only the ellipsis remains.
    expect(truncateWithEllipsis("🌍🌍", 2,),).toBe("…",);
    expect(truncateWithEllipsis("🌍🌍🌍", 3,),).toBe("🌍…",);
  });

  test("the unit cap wins over the code-point count", () => {
    // 2 code points but 4 UTF-16 units: maxLen 3 admits one whole emoji
    // plus the ellipsis, not the whole string.
    expect(truncateWithEllipsis("🌍🌍", 3,),).toBe("🌍…",);
    // maxLen 2 admits no whole emoji at all.
    expect(truncateWithEllipsis("🌍a", 2,),).toBe("…",);
  });

  test("astral string exactly at the limit stays unchanged", () => {
    expect(truncateWithEllipsis("🌍🌍", 4,),).toBe("🌍🌍",);
  });

  test("astral results stay within maxLen, whole-code-point, ellipsis-terminated", () => {
    for (
      const [input, maxLen,] of [
        ["🌍🌍🌍", 1,],
        ["🌍🌍🌍", 2,],
        ["🌍🌍🌍", 3,],
        ["🌍🌍🌍", 4,],
        ["🌍🌍🌍", 5,],
        ["🌍🌍🌍", 6,],
        ["🌍🌍🌍", 7,],
        ["a🌍b🌍c", 3,],
        ["a🌍b🌍c", 4,],
        ["a🌍b🌍c", 5,],
        ["🌍abc", 2,],
        ["🌍abc", 3,],
        ["abc🌍", 4,],
      ] as Array<[string, number,]>
    ) {
      const out = truncateWithEllipsis(input, maxLen,);
      expect(out.length,).toBeLessThanOrEqual(maxLen,);
      // No lone surrogate anywhere in the result.
      for (let i = 0; i < out.length; i++) {
        const unit = out.charCodeAt(i,);
        const high = unit >= 0xD800 && unit <= 0xDBFF;
        const low = unit >= 0xDC00 && unit <= 0xDFFF;
        if (high) { expect(out.charCodeAt(i + 1,) ?? 0,).toBeGreaterThanOrEqual(0xDC00,); }
        if (low) { expect(i,).toBeGreaterThan(0,); }
      }

      if (input.length > maxLen) {
        expect(out.endsWith("…",),).toBe(true,);
      }
    }
  });

  test("short input is returned unchanged (identity)", () => {
    expect(truncateWithEllipsis("🌍🌍", 4,),).toBe("🌍🌍",);
    expect(truncateWithEllipsis("世界 🌍!", 6,),).toBe("世界 🌍!",);
    expect(truncateWithEllipsis("abc", 100,),).toBe("abc",);
  });

  test("result never ends with a lone high surrogate before the ellipsis", () => {
    for (
      const [input, maxLen,] of [
        ["🌍🌍🌍", 2,],
        ["🌍🌍🌍", 3,],
        ["🌍🌍🌍", 4,],
        ["🌍🌍🌍", 5,],
        ["a🌍b🌍c", 3,],
        ["a🌍b🌍c", 4,],
        ["🌍abc", 2,],
      ] as Array<[string, number,]>
    ) {
      const out = truncateWithEllipsis(input, maxLen,);
      if (!out.endsWith("…",)) { continue; }
      const beforeEllipsis = out.slice(0, -1,);
      const last = beforeEllipsis.codePointAt(beforeEllipsis.length - 1,);
      expect(last === undefined || last < 0xd800 || last > 0xdbff,).toBe(true,);
    }
  });
});
