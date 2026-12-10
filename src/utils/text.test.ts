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
});
