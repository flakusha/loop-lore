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

  test("maxLen 0 returns a prefix plus the ellipsis (longer than the limit)", () => {
    // Quirk: negative slice index. slice(0, -1) keeps everything but the last
    // char, so the result can exceed maxLen for maxLen <= 0. Current behaviour.
    expect(truncateWithEllipsis("abc", 0,),).toBe("ab…",);
  });

  test("maxLen 1 is just the ellipsis", () => {
    expect(truncateWithEllipsis("abc", 1,),).toBe("…",);
  });

  test("keeps multi-byte text intact when under the limit", () => {
    expect(truncateWithEllipsis("世界 🌍!", 6,),).toBe("世界 🌍!",);
  });

  test("truncates by UTF-16 code units and may split a surrogate pair", () => {
    // Current behaviour: `length` counts UTF-16 units, so a cut through an
    // astral character yields a lone high surrogate plus the ellipsis.
    expect(truncateWithEllipsis("🌍🌍", 2,),).toBe(`${String.fromCharCode(0xd83c,)}…`,);
  });
});
