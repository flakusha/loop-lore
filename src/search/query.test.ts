// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the pure search query builders.
 *
 * Covers FTS5 operator injection prevention via quoting, quote escaping,
 * whitespace collapsing, and SQL LIKE metacharacter escaping.
 */

import { describe, expect, test, } from "bun:test";
import { buildFtsQuery, escapeLike, } from "./query";

describe("buildFtsQuery", () => {
  test("wraps a plain token in double quotes", () => {
    expect(buildFtsQuery("dragon",),).toBe('"dragon"',);
  });

  test("joins multiple tokens with the FTS5 default AND", () => {
    expect(buildFtsQuery("red  dragon",),).toBe('"red" "dragon"',);
  });

  test("collapses every whitespace class between tokens", () => {
    expect(buildFtsQuery("red\tdragon\nhoard",),).toBe('"red" "dragon" "hoard"',);
  });

  test("drops empty tokens from leading, trailing and repeated whitespace", () => {
    expect(buildFtsQuery("  axe  ",),).toBe('"axe"',);
    expect(buildFtsQuery("a   b",),).toBe('"a" "b"',);
  });

  test("escapes inner double quotes so they match literally", () => {
    expect(buildFtsQuery('say "hi"',),).toBe('"say" """hi"""',);
    expect(buildFtsQuery('"',),).toBe('""""',);
  });

  test("neutralizes FTS5 operator syntax as literal terms", () => {
    expect(buildFtsQuery("NEAR(a b) sword*",),).toBe('"NEAR(a" "b)" "sword*"',);
    expect(buildFtsQuery("a -> b",),).toBe('"a" "->" "b"',);
    expect(buildFtsQuery("a OR b",),).toBe('"a" "OR" "b"',);
  });

  test("returns an empty string for blank or whitespace-only input", () => {
    expect(buildFtsQuery("",),).toBe("",);
    expect(buildFtsQuery("   \t\n  ",),).toBe("",);
  });
});

describe("escapeLike", () => {
  test("escapes the three LIKE metacharacters", () => {
    expect(escapeLike("50%",),).toBe("50\\%",);
    expect(escapeLike("under_score",),).toBe("under\\_score",);
    expect(escapeLike("back\\slash",),).toBe("back\\\\slash",);
  });

  test("escapes a metacharacter-dense string in one pass", () => {
    expect(escapeLike("a_b%c\\d",),).toBe("a\\_b\\%c\\\\d",);
  });

  test("leaves ordinary text untouched", () => {
    expect(escapeLike("plain text",),).toBe("plain text",);
    expect(escapeLike("",),).toBe("",);
  });
});
