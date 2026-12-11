// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Record narrowing in the ACP base: the array-excluding variant used by the
 * bridges that must never treat a JSON array as a params object.
 *
 * Resource contract: pure — no child process, no database, no ports, no
 * module state.
 */
import { describe, expect, it, } from "bun:test";
import { asRecordNonArray, } from "./acp-base";

describe("asRecordNonArray", () => {
  it("returns null for an array", () => {
    expect(asRecordNonArray([1, 2,],),).toBeNull();
  });

  it("returns null for null and for primitives", () => {
    expect(asRecordNonArray(null,),).toBeNull();
    expect(asRecordNonArray("str",),).toBeNull();
  });

  it("returns the record itself for a plain object", () => {
    const value = { id: 1, };
    expect(asRecordNonArray(value,),).toBe(value,);
  });
});
