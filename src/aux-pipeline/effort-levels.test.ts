// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { WIRE_EFFORT_LEVELS, type WireEffortLevel, } from "./effort-levels";

describe("WIRE_EFFORT_LEVELS", () => {
  test("is the exact llama.cpp reasoning_effort vocabulary in order", () => {
    expect(WIRE_EFFORT_LEVELS,).toEqual(["none", "low", "medium", "high",],);
  });

  test("contains no duplicate levels", () => {
    expect(new Set(WIRE_EFFORT_LEVELS,).size,).toBe(WIRE_EFFORT_LEVELS.length,);
  });

  test("every level round-trips as a WireEffortLevel", () => {
    for (const level of WIRE_EFFORT_LEVELS) {
      const wire: WireEffortLevel = level;
      expect(WIRE_EFFORT_LEVELS,).toContain(wire,);
    }
  });
});
