// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Encounter defaults: phase and outcome shapes, probability totals and
 * fresh-object independence for each builder call.
 */
import { describe, expect, test, } from "bun:test";
import { buildDefaultOutcomes, buildDefaultPhases, } from "./defaults";

describe("encounter defaults", () => {
  test("buildDefaultPhases returns the three documented phases", () => {
    expect(buildDefaultPhases(),).toEqual([
      {
        name: "Foreplay",
        duration: 3,
        actionsAvailable: ["kissing", "touching", "teasing",],
        arousalEffects: [{ target: "partner", amount: 15, },],
        narrativeBeats: ["Building tension...",],
      },
      {
        name: "Main",
        duration: 5,
        actionsAvailable: ["all",],
        arousalEffects: [{ target: "all", amount: 25, },],
        narrativeBeats: ["The encounter intensifies...",],
      },
      {
        name: "Aftercare",
        duration: 2,
        actionsAvailable: ["cuddling", "talking", "resting",],
        arousalEffects: [{ target: "all", amount: -10, },],
        narrativeBeats: ["A moment of calm...",],
      },
    ],);
  });

  test("buildDefaultOutcomes returns the documented outcomes and effects", () => {
    expect(buildDefaultOutcomes(),).toEqual([
      {
        type: "satisfaction",
        probability: 0.7,
        effects: {
          intimacyChange: 5,
          moodChange: 10,
          satisfactionBonus: 15,
          memoryCreated: true,
          reputationChange: 0,
        },
      },
      {
        type: "dissatisfaction",
        probability: 0.2,
        effects: {
          intimacyChange: -2,
          moodChange: -5,
          satisfactionBonus: 0,
          memoryCreated: true,
          reputationChange: 0,
        },
      },
      {
        type: "bonding",
        probability: 0.1,
        effects: {
          intimacyChange: 10,
          moodChange: 15,
          satisfactionBonus: 20,
          memoryCreated: true,
          reputationChange: 0,
        },
      },
    ],);
  });

  test("outcome probabilities sum to 1", () => {
    const total = buildDefaultOutcomes().reduce((sum, outcome,) => sum + outcome.probability, 0,);

    expect(total,).toBeCloseTo(1, 10,);
  });

  test("two calls return independent phase and outcome objects", () => {
    const phasesA = buildDefaultPhases();
    const phasesB = buildDefaultPhases();
    const outcomesA = buildDefaultOutcomes();
    const outcomesB = buildDefaultOutcomes();

    expect(phasesA,).not.toBe(phasesB,);
    expect(phasesA[0],).not.toBe(phasesB[0],);
    expect(outcomesA,).not.toBe(outcomesB,);
    expect(outcomesA[0]?.effects,).not.toBe(outcomesB[0]?.effects,);

    phasesA[0]?.actionsAvailable.push("mutated",);
    phasesA[0]?.arousalEffects.push({ target: "self", amount: 1, },);
    if (outcomesA[0]) { outcomesA[0].effects.moodChange = 999; }

    expect(phasesB[0]?.actionsAvailable,).toEqual(["kissing", "touching", "teasing",],);
    expect(phasesB[0]?.arousalEffects,).toHaveLength(1,);
    expect(outcomesB[0]?.effects.moodChange,).toBe(10,);
  });
});
