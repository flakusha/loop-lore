/**
 * Battle Social-Offensive Tests
 *
 * Pins intimidation margins and morale-drop caps.
 */
import { describe, expect, it, setSystemTime, } from "bun:test";
import { type MoraleState, } from "./integration-schemas/morale.js";
import {
  calculateDemoralizeEffect,
  calculateIntimidationEffect,
  calculateTauntEffect,
} from "./social-integration/offensive.js";

function morale(value: number,): MoraleState {
  return { characterId: "c1", value, level: "steady", modifiers: [], lastUpdated: "t", };
}

describe("calculateIntimidationEffect", () => {
  it("succeeds on positive margin with capped morale drop", () => {
    const res = calculateIntimidationEffect(10, 50, 1, morale(0,),);
    expect(res.success,).toBe(true,);
    expect(res.margin,).toBe(20,);
    expect(res.moraleEffect,).toBe(-10,);
  });

  it("caps the morale drop at 30", () => {
    const res = calculateIntimidationEffect(20, 100, 1, morale(0,),);
    expect(res.success,).toBe(true,);
    expect(res.moraleEffect,).toBe(-30,);
  });

  it("leaves morale untouched on failure", () => {
    const before = morale(100,);
    const res = calculateIntimidationEffect(1, 0, 1, before,);
    expect(res.success,).toBe(false,);
    expect(res.moraleEffect,).toBe(0,);
    expect(res.targetMorale,).toBe(before,);
  });

  // ── Edge cases ──────────────────────────────────────────────

  it("negative attacker intimidation produces a negative margin", () => {
    const res = calculateIntimidationEffect(1, -100, 1, morale(0,),);
    expect(res.success,).toBe(false,);
    expect(res.margin,).toBeLessThan(0,);
    expect(res.moraleEffect,).toBe(0,);
  });

  it("zero attacker intimidation with zero morale target resolves with margin 0 (failure)", () => {
    // attackerBonus = 0 + 1*2 = 2; targetResistance = 50 + 0*0.5 = 50.
    // margin = -48, success=false.
    const res = calculateIntimidationEffect(1, 0, 1, morale(0,),);
    expect(res.success,).toBe(false,);
    expect(res.moraleEffect,).toBe(0,);
  });

  it("high morale target boosts resistance (harder to intimidate)", () => {
    // targetResistance = 50 + 80*0.5 = 90. attackerBonus = 50 + 1*2 = 52.
    // margin = -38, failure.
    const res = calculateIntimidationEffect(1, 50, 1, morale(80,),);
    expect(res.success,).toBe(false,);
    expect(res.margin,).toBe(-38,);
  });

  it("target morale of exactly 100 (max) yields maximum resistance", () => {
    // resistance = 50 + 50 = 100; attackerBonus = 50 + 2 = 52; margin = -48.
    const res = calculateIntimidationEffect(1, 50, 1, morale(100,),);
    expect(res.margin,).toBe(-48,);
    expect(res.success,).toBe(false,);
  });

  it("NaN attacker level does not throw and yields a NaN margin", () => {
    const res = calculateIntimidationEffect(NaN, 50, 1, morale(0,),);
    // NaN propagates through the math.
    expect(Number.isNaN(res.margin,),).toBe(true,);
    expect(res.success,).toBe(false,);
  });

  it("attackerLevel = 0 makes the bonus a flat attackerIntimidation", () => {
    const res = calculateIntimidationEffect(0, 60, 1, morale(0,),);
    // attackerBonus = 60 + 0 = 60; resistance = 50; margin = 10.
    expect(res.margin,).toBe(10,);
    expect(res.success,).toBe(true,);
  });

  it("on success, the new targetMorale reflects a morale drop", () => {
    const before = morale(50,);
    const res = calculateIntimidationEffect(10, 100, 5, before,);
    expect(res.success,).toBe(true,);
    // Morale must have moved downward by the (capped) drop.
    expect(res.targetMorale.value,).toBeLessThan(before.value,);
    // Reason should mention "intimidated".
    expect(res.targetMorale.modifiers.some((m,) => m.reason === "intimidated"),).toBe(true,);
  });

  it("attackerLevel is unused — different levels with same other inputs yield same margin", () => {
    const a = calculateIntimidationEffect(10, 50, 1, morale(0,),);
    const b = calculateIntimidationEffect(10, 50, 99, morale(0,),);
    expect(a.margin,).toBe(b.margin,);
    expect(a.success,).toBe(b.success,);
  });
});

describe("calculateTauntEffect", () => {
  it("aggressive personality is easiest to taunt and applies -15 morale", () => {
    // appliedAt and lastUpdated are two clock reads; freeze the clock so a
    // millisecond tick between them cannot flake the equality assertion.
    setSystemTime(new Date("2026-01-01T00:00:00.000Z",),);
    const before = morale(50,);
    const res = calculateTauntEffect(40, before, "aggressive",);
    // bonus = 40 + 10 = 50; resistance = 50 - 10 = 40; margin = 10.
    expect(res.action,).toBe("taunt",);
    expect(res.margin,).toBe(10,);
    expect(res.success,).toBe(true,);
    expect(res.moraleEffect,).toBe(-15,);
    expect(res.targetMorale.value,).toBe(35,);
    expect(res.targetMorale.modifiers,).toEqual([{
      reason: "taunted",
      value: -15,
      duration: 2,
      appliedAt: res.targetMorale.lastUpdated,
    },],);

    expect(res.narrative,).toBe("Taunt successful! Target becomes reckless.",);
    setSystemTime(new Date(),);
  });

  it("cautious personality raises resistance and failure leaves morale untouched", () => {
    const before = morale(50,);
    const res = calculateTauntEffect(40, before, "cautious",);
    // bonus = 40 - 10 = 30; resistance = 50 + 10 = 60; margin = -30.
    expect(res.margin,).toBe(-30,);
    expect(res.success,).toBe(false,);
    expect(res.moraleEffect,).toBe(0,);
    expect(res.targetMorale,).toBe(before,);
  });

  it("neutral personality uses baseline resistance", () => {
    const before = morale(50,);
    const res = calculateTauntEffect(40, before, "neutral",);
    expect(res.margin,).toBe(-10,);
    expect(res.success,).toBe(false,);
    expect(res.moraleEffect,).toBe(0,);
    expect(res.targetMorale,).toBe(before,);
  });

  it("personality switch changes the margin across aggressive, neutral and cautious", () => {
    const aggressive = calculateTauntEffect(60, morale(50,), "aggressive",);
    const neutral = calculateTauntEffect(60, morale(50,), "neutral",);
    const cautious = calculateTauntEffect(60, morale(50,), "cautious",);
    expect(aggressive.margin,).toBe(30,);
    expect(neutral.margin,).toBe(10,);
    expect(cautious.margin,).toBe(-10,);
  });

  it("backfires with +5 morale when a failed taunt hits morale below 30", () => {
    const before = morale(20,);
    const res = calculateTauntEffect(10, before, "cautious",);
    // margin = (10 - 10) - (50 + 10) = -60; failure, morale 20 < 30.
    expect(res.success,).toBe(false,);
    expect(res.moraleEffect,).toBe(5,);
    expect(res.targetMorale.value,).toBe(25,);
    expect(res.targetMorale.modifiers[0]?.reason,).toBe("taunted",);
    expect(res.targetMorale.modifiers[0]?.value,).toBe(5,);
  });

  it("does not backfire at exactly morale 30", () => {
    const before = morale(30,);
    const res = calculateTauntEffect(10, before, "neutral",);
    expect(res.success,).toBe(false,);
    expect(res.moraleEffect,).toBe(0,);
    expect(res.targetMorale,).toBe(before,);
  });

  it("success wins over low-morale backfire", () => {
    const before = morale(20,);
    const res = calculateTauntEffect(60, before, "neutral",);
    expect(res.margin,).toBe(10,);
    expect(res.success,).toBe(true,);
    expect(res.moraleEffect,).toBe(-15,);
    expect(res.targetMorale.value,).toBe(5,);
  });
});

describe("calculateDemoralizeEffect", () => {
  it("succeeds on positive margin with half-margin morale drop", () => {
    // appliedAt and lastUpdated are two clock reads; freeze the clock so a
    // millisecond tick between them cannot flake the equality assertion.
    setSystemTime(new Date("2026-01-01T00:00:00.000Z",),);
    const before = morale(50,);
    const res = calculateDemoralizeEffect(60, 5, before,);
    // bonus = 60 + 10 = 70; resistance = 50 + 15 = 65; margin = 5; drop = 2.5.
    expect(res.action,).toBe("demoralize",);
    expect(res.margin,).toBe(5,);
    expect(res.success,).toBe(true,);
    expect(res.moraleEffect,).toBe(-2.5,);
    expect(res.targetMorale.value,).toBe(47.5,);
    expect(res.targetMorale.modifiers,).toEqual([{
      reason: "demoralized",
      value: -2.5,
      duration: 4,
      appliedAt: res.targetMorale.lastUpdated,
    },],);

    expect(res.narrative,).toBe("Demoralize successful! Target\u0027s morale drops by 2.5.",);
    setSystemTime(new Date(),);
  });

  it("caps the morale drop at 25", () => {
    const res = calculateDemoralizeEffect(200, 20, morale(0,),);
    // bonus = 240; resistance = 50; margin = 190; half = 95 -> capped at 25.
    expect(res.margin,).toBe(190,);
    expect(res.success,).toBe(true,);
    expect(res.moraleEffect,).toBe(-25,);
    expect(res.targetMorale.modifiers[0]?.value,).toBe(-25,);
  });

  it("leaves morale untouched on failure", () => {
    const before = morale(80,);
    const res = calculateDemoralizeEffect(0, 1, before,);
    // bonus = 2; resistance = 50 + 24 = 74; margin = -72.
    expect(res.margin,).toBe(-72,);
    expect(res.success,).toBe(false,);
    expect(res.moraleEffect,).toBe(0,);
    expect(res.targetMorale,).toBe(before,);
  });

  it("margin of exactly 0 is a failure", () => {
    const before = morale(0,);
    const res = calculateDemoralizeEffect(50, 0, before,);
    // bonus = 50; resistance = 50; margin = 0.
    expect(res.margin,).toBe(0,);
    expect(res.success,).toBe(false,);
    expect(res.moraleEffect,).toBe(0,);
    expect(res.targetMorale,).toBe(before,);
  });

  it("higher target morale raises resistance by 0.3 per point", () => {
    const low = calculateDemoralizeEffect(100, 1, morale(0,),);
    const high = calculateDemoralizeEffect(100, 1, morale(100,),);
    expect(low.margin,).toBe(52,);
    expect(high.margin,).toBe(22,);
    expect(low.margin - high.margin,).toBe(30,);
  });
});
