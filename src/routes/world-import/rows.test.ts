// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { rowsOf, strOrNull, } from "./rows";
import type { Row, } from "./types";

describe("rowsOf", () => {
  test("returns [] for every non-array value", () => {
    for (const value of [undefined, null, 0, 42, "", "rows", true, false, {}, { a: 1, },]) {
      expect(rowsOf(value,),).toEqual([],);
    }
  });

  test("returns [] for an empty array", () => {
    expect(rowsOf([],),).toEqual([],);
  });

  test("keeps only object elements in order, dropping null and primitives", () => {
    const first: Row = { name: "first", };
    const second: Row = { name: "second", };
    const result = rowsOf([
      first,
      null,
      0,
      "text",
      undefined,
      false,
      true,
      second,
      Symbol("skip",),
      () => "skip",
    ],);

    expect(result,).toEqual([first, second,],);
    expect(result[0],).toBe(first,);
    expect(result[1],).toBe(second,);
  });

  test("returns a fresh array", () => {
    const input = [{ a: 1, },];
    expect(rowsOf(input,),).not.toBe(input,);
  });
});

describe("strOrNull", () => {
  test("returns strings verbatim, including the empty string", () => {
    const row: Row = { name: "Eldoria", empty: "", };
    expect(strOrNull(row, "name",),).toBe("Eldoria",);
    expect(strOrNull(row, "empty",),).toBe("",);
  });

  test("returns null for an existing null value and a missing key", () => {
    expect(strOrNull({ key: null, }, "key",),).toBeNull();
    expect(strOrNull({}, "missing",),).toBeNull();
  });

  test("returns null for numbers, booleans, objects and arrays", () => {
    const row: Row = { num: 42, zero: 0, flag: true, obj: { a: 1, }, list: ["a",], undef: undefined, };
    for (const key of ["num", "zero", "flag", "obj", "list", "undef",]) {
      expect(strOrNull(row, key,),).toBeNull();
    }
  });
});
