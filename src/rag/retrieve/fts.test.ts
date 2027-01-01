// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { MAX_FTS_TERMS, sanitizeFtsMatchQuery, } from "./fts";

describe("sanitizeFtsMatchQuery", () => {
  test("quotes terms and joins them with OR", () => {
    expect(sanitizeFtsMatchQuery("alpha beta",),).toBe(`"alpha" OR "beta"`,);
  });

  test("treats FTS operators, quotes, and punctuation as separators", () => {
    expect(sanitizeFtsMatchQuery(`alpha" OR NEAR( * - :`,),).toBe(`"alpha" OR "OR" OR "NEAR"`,);
    expect(sanitizeFtsMatchQuery(`alpha") ; DROP TABLE x; --`,),).toBe(
      `"alpha" OR "DROP" OR "TABLE" OR "x"`,
    );
  });

  test("returns null when no terms remain", () => {
    expect(sanitizeFtsMatchQuery("",),).toBeNull();
    expect(sanitizeFtsMatchQuery("   ",),).toBeNull();
    expect(sanitizeFtsMatchQuery(`"*()::`,),).toBeNull();
  });

  test("keeps unicode letters and caps the term count", () => {
    expect(sanitizeFtsMatchQuery("héllo 世界",),).toBe(`"héllo" OR "世界"`,);
    const long = Array.from({ length: MAX_FTS_TERMS + 5, }, (_, index,) => `t${index}`,).join(" ",);
    expect(sanitizeFtsMatchQuery(long,)!.split(" OR ",),).toHaveLength(MAX_FTS_TERMS,);
  });
});
