// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { decodeEmbeddingBlob, normalizeVector, } from "./vector";

describe("decodeEmbeddingBlob", () => {
  test("round-trips a Float32 blob", () => {
    const blob = new Uint8Array(new Float32Array([1.5, -2.25, 0,],).buffer,);
    const decoded = decodeEmbeddingBlob(blob,);
    expect(Array.from(decoded,),).toEqual([1.5, -2.25, 0,],);
  });

  test("truncates to the requested dimensions when present", () => {
    const blob = new Uint8Array(new Float32Array([1, 2, 3,],).buffer,);
    expect(Array.from(decodeEmbeddingBlob(blob, 2,),),).toEqual([1, 2,],);
    expect(decodeEmbeddingBlob(blob, 99,).length,).toBe(3,);
  });
});

describe("normalizeVector", () => {
  test("unit-normalizes a vector", () => {
    const out = normalizeVector(new Float32Array([3, 4,],),);
    expect(out[0],).toBeCloseTo(0.6,);
    expect(out[1],).toBeCloseTo(0.8,);
  });

  test("returns an empty vector for zero magnitude", () => {
    expect(normalizeVector(new Float32Array([0, 0,],),).length,).toBe(0,);
  });

  test("returns an already-unit vector unchanged", () => {
    const unit = new Float32Array([1, 0,],);
    expect(normalizeVector(unit,),).toBe(unit,);
  });
});
