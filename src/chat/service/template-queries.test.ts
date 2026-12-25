// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { parseFeatures, } from "./template-queries";

describe("parseFeatures", () => {
  test("parses a JSON string array verbatim", () => {
    expect(parseFeatures('["voice","memory"]',),).toEqual(["voice", "memory",],);
    expect(parseFeatures("[]",),).toEqual([],);
  });

  test("null and empty raw values resolve to null, not an empty list", () => {
    expect(parseFeatures(null,),).toBeNull();
    expect(parseFeatures("",),).toBeNull();
  });

  test("malformed JSON resolves to null", () => {
    expect(parseFeatures("{not json",),).toBeNull();
    expect(parseFeatures('["unterminated"',),).toBeNull();
  });

  test("non-array JSON documents resolve to null", () => {
    expect(parseFeatures('{"features":true}',),).toBeNull();
    expect(parseFeatures('"voice"',),).toBeNull();
    expect(parseFeatures("42",),).toBeNull();
    expect(parseFeatures("null",),).toBeNull();
  });

  test("non-string elements are coerced with String()", () => {
    expect(parseFeatures("[1,true,null]",),).toEqual(["1", "true", "null",],);
    expect(parseFeatures("[\"a\",2]",),).toEqual(["a", "2",],);
  });
});
