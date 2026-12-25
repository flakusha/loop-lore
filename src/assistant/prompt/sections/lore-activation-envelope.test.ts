// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lorebook envelope depth: the world-level scan_depth is a CAP on each
 * entry's own depth, never a floor, so default envelopes change nothing.
 */
import { describe, expect, test, } from "bun:test";
import { effectiveScanDepth, MAX_SCAN_DEPTH, } from "./lore-activation";

describe("effectiveScanDepth", () => {
  test("keeps the entry depth when the envelope is unset", () => {
    expect(effectiveScanDepth(5, null,),).toBe(5,);
    expect(effectiveScanDepth(null, undefined,),).toBe(1,);
  });

  test("caps the entry depth at the envelope depth", () => {
    expect(effectiveScanDepth(5, 3,),).toBe(3,);
    expect(effectiveScanDepth(2, 8,),).toBe(2,);
  });

  test("is never a floor", () => {
    expect(effectiveScanDepth(null, 6,),).toBe(1,);
  });

  test("clamps both sides to MAX_SCAN_DEPTH", () => {
    expect(effectiveScanDepth(50, 100,),).toBe(MAX_SCAN_DEPTH,);
  });
});
