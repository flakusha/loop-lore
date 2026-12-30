// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { asArr, asObj, asStr, safeJson, } from "./json-helpers";

describe("json-helpers", () => {
  test("narrows objects/strings/arrays", () => {
    expect(asObj({ a: 1, },),).toEqual({ a: 1, },);
    expect(asObj([1,],),).toBeNull();
    expect(asObj(null,),).toBeNull();
    expect(asStr("x",),).toBe("x",);
    expect(asStr(1,),).toBeUndefined();
    expect(asArr([1, 2,],),).toEqual([1, 2,],);
    expect(asArr("x",),).toEqual([],);
  });

  test("safeJson parses or returns null", () => {
    expect(safeJson('{"a":1}',),).toEqual({ a: 1, },);
    expect(safeJson("{bad",),).toBeNull();
  });
});
