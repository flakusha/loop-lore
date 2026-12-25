/**
 * Tests for chat/service/template-queries.ts — features JSON column parsing
 * (pure, no DB).
 */
import { describe, expect, test, } from "bun:test";
import { parseFeatures, } from "./template-queries";

describe("parseFeatures — features JSON column", () => {
  test("null and empty strings yield null", () => {
    expect(parseFeatures(null,),).toBeNull();
    expect(parseFeatures("",),).toBeNull();
  });

  test("malformed JSON yields null", () => {
    expect(parseFeatures("not-json",),).toBeNull();
    expect(parseFeatures('["a",',),).toBeNull();
  });

  test("parsed non-array JSON yields null", () => {
    expect(parseFeatures('"just a string"',),).toBeNull();
    expect(parseFeatures('{"a":1}',),).toBeNull();
    expect(parseFeatures("null",),).toBeNull();
  });

  test("a JSON array of strings parses to the same strings", () => {
    expect(parseFeatures('["a","b"]',),).toEqual(["a", "b",],);
    expect(parseFeatures("[]",),).toEqual([],);
  });

  test("a mixed array is String()-coerced elementwise", () => {
    expect(parseFeatures("[1,null,true]",),).toEqual(["1", "null", "true",],);
    expect(parseFeatures('["a",2]',),).toEqual(["a", "2",],);
  });
});
