// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createMoraleState, } from "../integration-schemas";
import { calculateInspireEffect, calculateRallyEffect, } from "./support";

describe("rally/inspire morale effects", () => {
  test("a negative bonus never lowers ally morale", () => {
    const ally = createMoraleState("ally", 50,);

    const rally = calculateRallyEffect(-10, -10, ally,);
    expect(rally.moraleEffect,).toBe(0,);
    expect(rally.success,).toBe(false,);
    expect(rally.targetMorale.value,).toBe(50,);

    const inspire = calculateInspireEffect(-10, -10, ally,);
    expect(inspire.moraleEffect,).toBe(0,);
    expect(inspire.success,).toBe(false,);
    expect(inspire.targetMorale.value,).toBe(50,);
  });

  test("a morale already above the cap is never lowered", () => {
    const overCap = { ...createMoraleState("ally", 50,), value: 120, };

    expect(calculateRallyEffect(50, 10, overCap,).moraleEffect,).toBe(0,);
    expect(calculateInspireEffect(50, 10, overCap,).moraleEffect,).toBe(0,);
  });

  test("a positive bonus raises morale", () => {
    const ally = createMoraleState("ally", 50,);
    const rally = calculateRallyEffect(20, 5, ally,);

    expect(rally.moraleEffect,).toBe(6,);
    expect(rally.success,).toBe(true,);
    expect(rally.targetMorale.value,).toBe(56,);
  });
});
