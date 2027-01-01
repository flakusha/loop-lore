// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import type { LifecycleConfig, } from "../../lore/lifecycle";
import {
  isLoreDisputed,
  passesConfidenceFloor,
} from "./lore-lifecycle-gate";

const CFG: LifecycleConfig = {
  min_confidence: 25,
  decay_per_day: 0,
  distortion_cap: 80,
};

describe("passesConfidenceFloor", () => {
  test("legacy rows without lifecycle fields pass at the defaults", () => {
    // Missing fields resolve to confidence 100, distortion 0.
    expect(passesConfidenceFloor({}, CFG,),).toBe(true,);
  });

  test("distortion is subtracted from confidence before the floor", () => {
    // 30 - 10 = 20 < 25 fails; 35 - 10 = 25 meets the floor exactly.
    expect(passesConfidenceFloor({ confidence: 30, distortion_level: 10, }, CFG,),).toBe(false,);
    expect(passesConfidenceFloor({ confidence: 35, distortion_level: 10, }, CFG,),).toBe(true,);
  });

  test("low raw confidence fails even without distortion", () => {
    expect(passesConfidenceFloor({ confidence: 24, }, CFG,),).toBe(false,);
    expect(passesConfidenceFloor({ confidence: 25, }, CFG,),).toBe(true,);
  });

  test("extreme distortion zeroes the effective confidence", () => {
    expect(passesConfidenceFloor({ confidence: 100, distortion_level: 100, }, CFG,),).toBe(false,);
  });

  test("a stricter configured floor raises the bar", () => {
    const strict: LifecycleConfig = { ...CFG, min_confidence: 90, };
    expect(passesConfidenceFloor({ confidence: 100, }, strict,),).toBe(true,);
    expect(passesConfidenceFloor({ confidence: 89, }, strict,),).toBe(false,);
  });
});

describe("isLoreDisputed", () => {
  test("clean legacy rows are undisputed", () => {
    expect(isLoreDisputed({}, CFG,),).toBe(false,);
    expect(isLoreDisputed({ distortion_level: 79, }, CFG,),).toBe(false,);
  });

  test("distortion at or over the cap marks the entry disputed", () => {
    expect(isLoreDisputed({ distortion_level: 80, }, CFG,),).toBe(true,);
    // Out-of-range distortion clamps rather than escaping the cap check.
    expect(isLoreDisputed({ distortion_level: 120, }, CFG,),).toBe(true,);
  });

  test("only the exact manual flag value 1 flags an entry", () => {
    expect(isLoreDisputed({ disputed: 1, distortion_level: 10, }, CFG,),).toBe(true,);
    expect(isLoreDisputed({ disputed: 2, distortion_level: 10, }, CFG,),).toBe(false,);
    expect(isLoreDisputed({ disputed: 0, distortion_level: 10, }, CFG,),).toBe(false,);
  });

  test("a stricter cap disputes entries the default would pass", () => {
    const strict: LifecycleConfig = { ...CFG, distortion_cap: 50, };
    expect(isLoreDisputed({ distortion_level: 60, }, strict,),).toBe(true,);
    expect(isLoreDisputed({ distortion_level: 60, }, CFG,),).toBe(false,);
  });
});
