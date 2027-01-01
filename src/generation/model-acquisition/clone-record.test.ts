// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { cloneRecord, } from "./clone-record";

describe("cloneRecord", () => {
  test("clones plain objects and rejects non-records", () => {
    const src = { a: 1, nested: { b: 2, }, };
    const out = cloneRecord(src,);
    expect(out,).toEqual(src,);
    expect(out,).not.toBe(src,);
    expect(cloneRecord(null,),).toBeUndefined();
    expect(cloneRecord([1,],),).toBeUndefined();
    expect(cloneRecord("x",),).toBeUndefined();
  });
});
