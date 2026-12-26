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
    expect(truncateWithEllipsis("🌍🌍", 2,),).toBe("🌍…",);
    expect(truncateWithEllipsis("🌍🌍🌍", 3,),).toBe("🌍🌍…",);
  });

  test("a short astral string is never grown by truncation", () => {
    // 2 code points but 4 UTF-16 units: the unit fast path misses it, yet
    // the code-point count fits maxLen, so the string stays unchanged
    // instead of gaining an ellipsis.
    expect(truncateWithEllipsis("🌍🌍", 3,),).toBe("🌍🌍",);
    // Unit-triggered truncation still applies when the unit length alone
    // exceeds maxLen (equal units in and out, maxLen characters).
    expect(truncateWithEllipsis("🌍a", 2,),).toBe("🌍…",);
  });

  test("astral string exactly at the limit stays unchanged", () => {
    expect(truncateWithEllipsis("🌍🌍", 4,),).toBe("🌍🌍",);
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
