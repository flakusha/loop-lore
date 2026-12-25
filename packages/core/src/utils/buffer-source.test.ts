// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { toBufferSource, toBufferSourceCopy, } from "./buffer-source";

describe("toBufferSource", () => {
  test("returns the same bytes without copying", () => {
    const bytes = new Uint8Array([1, 2, 3,],);
    expect(toBufferSource(bytes,),).toBe(bytes,);
    expect(toBufferSource(bytes,).byteLength,).toBe(3,);
  });
});

describe("toBufferSourceCopy", () => {
  test("copies the bytes into a fresh buffer", () => {
    const bytes = new Uint8Array([1, 2, 3,],);
    const copy = toBufferSourceCopy(bytes,);
    expect(copy,).not.toBe(bytes,);
    expect([...copy,],).toEqual([1, 2, 3,],);
  });

  test("a later write to the source does not change the copy", () => {
    const bytes = new Uint8Array([1, 2, 3,],);
    const copy = toBufferSourceCopy(bytes,);
    bytes[0] = 9;
    expect(copy[0],).toBe(1,);
  });
});
