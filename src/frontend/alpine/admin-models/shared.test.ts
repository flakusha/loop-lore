// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { parseParamSizeOr, } from "./shared";

describe("parseParamSizeOr", () => {
  test("B/billion suffix parses as billions", () => {
    expect(parseParamSizeOr("8B", -1,),).toBe(8,);
    expect(parseParamSizeOr("13b", -1,),).toBe(13,);
    expect(parseParamSizeOr("1.5B", -1,),).toBe(1.5,);
    expect(parseParamSizeOr("2 billion", -1,),).toBe(2,);
  });

  test("M/million suffix converts to billions", () => {
    expect(parseParamSizeOr("110M", -1,),).toBe(0.11,);
    expect(parseParamSizeOr("110 million", -1,),).toBe(0.11,);
    expect(parseParamSizeOr("7m", -1,),).toBeCloseTo(0.007,);
  });

  test("K/thousand suffix converts to billions", () => {
    expect(parseParamSizeOr("500k", -1,),).toBeCloseTo(0.0005,);
    expect(parseParamSizeOr("500K", -1,),).toBeCloseTo(0.0005,);
    expect(parseParamSizeOr("1 thousand", -1,),).toBeCloseTo(0.000001,);
  });

  test("bare number means billions and tolerates whitespace", () => {
    expect(parseParamSizeOr("7", -1,),).toBe(7,);
    expect(parseParamSizeOr("  7 ", -1,),).toBe(7,);
    expect(parseParamSizeOr("0.5b", -1,),).toBe(0.5,);
  });

  test("unparseable labels return the fallback unchanged", () => {
    expect(parseParamSizeOr("garbage", 3,),).toBe(3,);
    expect(parseParamSizeOr("", 0,),).toBe(0,);
    expect(parseParamSizeOr("8TB", -1,),).toBe(-1,);
    expect(parseParamSizeOr("8 B!", -1,),).toBe(-1,);
    expect(parseParamSizeOr("-.5", -1,),).toBe(-1,);
    expect(parseParamSizeOr(".5", -1,),).toBe(-1,);
    expect(parseParamSizeOr("m", -1,),).toBe(-1,);
  });
});
