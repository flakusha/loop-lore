// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { asBool, asNumber, asRecordArray, asStringArray, parseLicenseRows, } from "./capabilities-parse-fields";

describe("capability field helpers", () => {
  test("coerce defensively", () => {
    expect(asBool(true,),).toBe(true,);
    expect(asBool("true",),).toBe(false,);
    expect(asNumber(3,),).toBe(3,);
    expect(asNumber(Number.NaN,),).toBe(0,);
    expect(asNumber("3",),).toBe(0,);
  });

  test("array helpers drop malformed entries", () => {
    expect(asStringArray(["a", 1, "", null,],),).toEqual(["a",],);
    expect(asStringArray("nope",),).toEqual([],);
    expect(asRecordArray([{ a: 1, }, null, "x",],),).toEqual([{ a: 1, },],);
    expect(asRecordArray(undefined,),).toEqual([],);
  });

  test("license rows keep only advertised fields", () => {
    expect(
      parseLicenseRows([
        { license: "mit", gated: true, license_url: "https://x", extra: "ignored", },
        { gated: false, },
        "nope",
      ],),
    ).toEqual([
      { license: "mit", licenseUrl: "https://x", commercialTerms: "", gated: true, },
      { license: "", commercialTerms: "", gated: false, },
    ],);
  });
});
