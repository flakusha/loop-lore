// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for the BDI plan prompt, parser, and fallback
 * (pure, no DB, no LLM, no logger).
 */
import { describe, expect, test, } from "bun:test";
import {
  buildPlanPrompt,
  fallbackPlan,
  MAX_ACTIVITIES,
  parsePlan,
  PLAN_PRIORITIES,
  type PlanFacts,
} from "./bdi-plan-shape";

const SYSTEM_PROMPT =
  'You plan one in-world day for a single character. Reply with ONE JSON object and nothing else: {"summary": string, "priority": one of "low", "normal", "high", "critical", "activities": [{"description": string, "score": number 0-100}]} At most 5 activities, most important first.';

function facts(overrides: Partial<PlanFacts> = {},): PlanFacts {
  return {
    actorName: "Mira",
    worldName: "Harbor City",
    locationId: "loc-1",
    locationName: "The Docks",
    health: 80,
    mentalState: "calm",
    movementPattern: "patrol",
    prevSummary: "Walked the market and spoke to the ferryman.",
    prevPriority: "normal",
    ...overrides,
  };
}

describe("buildPlanPrompt", () => {
  test("emits the exact system prompt and populated user message", () => {
    const messages = buildPlanPrompt(facts(), "2026-12-25",);

    expect(messages,).toEqual([
      { role: "system", content: SYSTEM_PROMPT, },
      {
        role: "user",
        content: [
          "Date: 2026-12-25",
          "Actor: Mira",
          "World: Harbor City",
          "Location: The Docks",
          "Health: 80",
          "Mental state: calm",
          "Movement pattern: patrol",
          "Yesterday's plan (normal): Walked the market and spoke to the ferryman.",
        ].join("\n",),
      },
    ],);
  });

  test("uses unknown for a null world and unrecorded/none for null fields", () => {
    const messages = buildPlanPrompt(
      facts({
        worldName: null,
        locationId: null,
        locationName: null,
        health: null,
        mentalState: null,
        movementPattern: null,
        prevSummary: null,
        prevPriority: null,
      },),
      "2026-12-25",
    );

    expect(messages[1]?.content,).toBe(
      [
        "Date: 2026-12-25",
        "Actor: Mira",
        "World: unknown",
        "Location: unrecorded",
        "Health: unrecorded",
        "Mental state: unrecorded",
        "Movement pattern: unrecorded",
        "Yesterday's plan (none): none",
      ].join("\n",),
    );
  });

  test("prefers locationId when locationName is null", () => {
    const messages = buildPlanPrompt(
      facts({ locationName: null, locationId: "loc-99", },),
      "2026-12-25",
    );

    expect(messages[1]?.content,).toContain("Location: loc-99",);
  });

  test("keeps a zero health value instead of treating it as missing", () => {
    const messages = buildPlanPrompt(facts({ health: 0, },), "2026-12-25",);

    expect(messages[1]?.content,).toContain("Health: 0",);
  });
});

describe("parsePlan", () => {
  const valid = {
    summary: "Check the harbor and visit the market.",
    priority: "normal" as const,
    activities: [
      { description: "Inspect the docks", score: 80, },
      { description: "Buy supplies", score: 55, },
    ],
  };

  const validJson = JSON.stringify(valid,);

  test("parses a bare JSON object", () => {
    expect(parsePlan(validJson, MAX_ACTIVITIES,),).toEqual(valid,);
  });

  test("parses JSON inside a json code fence", () => {
    expect(parsePlan("```json\n" + validJson + "\n```", MAX_ACTIVITIES,),).toEqual(valid,);
  });

  test("parses JSON inside a bare code fence", () => {
    expect(parsePlan("```\n" + validJson + "\n```", MAX_ACTIVITIES,),).toEqual(valid,);
  });

  test("extracts the JSON object from surrounding prose", () => {
    const raw = "Sure, here is the plan:\n" + validJson + "\nHope it helps.";

    expect(parsePlan(raw, MAX_ACTIVITIES,),).toEqual(valid,);
  });

  test("returns null when there is no JSON object or it is malformed", () => {
    expect(parsePlan("no json here", MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan("", MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan("{ not valid json }", MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan("{", MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan("null", MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan("[1, 2, 3]", MAX_ACTIVITIES,),).toBeNull();
  });

  test("rejects a missing or blank summary", () => {
    expect(parsePlan(JSON.stringify({ ...valid, summary: undefined, },), MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan(JSON.stringify({ ...valid, summary: "   ", },), MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan(JSON.stringify({ ...valid, summary: 42, },), MAX_ACTIVITIES,),).toBeNull();
  });

  test("rejects an unknown priority and lowercases/trims accepted values", () => {
    expect(parsePlan(JSON.stringify({ ...valid, priority: "urgent", },), MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan(JSON.stringify({ ...valid, priority: 1, },), MAX_ACTIVITIES,),).toBeNull();

    const parsed = parsePlan(JSON.stringify({ ...valid, priority: "  CrItIcAl ", },), MAX_ACTIVITIES,);
    expect(parsed?.priority,).toBe(PLAN_PRIORITIES.Critical,);
  });

  test("accepts every PLAN_PRIORITIES value", () => {
    for (const priority of Object.values(PLAN_PRIORITIES,)) {
      expect(parsePlan(JSON.stringify({ ...valid, priority, },), MAX_ACTIVITIES,)?.priority,).toBe(priority,);
    }
  });

  test("rejects missing, non-array, or empty activities", () => {
    expect(parsePlan(JSON.stringify({ ...valid, activities: undefined, },), MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan(JSON.stringify({ ...valid, activities: "swim", },), MAX_ACTIVITIES,),).toBeNull();
    expect(parsePlan(JSON.stringify({ ...valid, activities: [], },), MAX_ACTIVITIES,),).toBeNull();
    expect(
      parsePlan(
        JSON.stringify({ ...valid, activities: [{ description: "  ", score: 10, }, null, "bad",], },),
        MAX_ACTIVITIES,
      ),
    ).toBeNull();
  });

  test("skips malformed activity entries and caps at maxActivities", () => {
    const raw = JSON.stringify({
      ...valid,
      activities: [
        { description: "One", score: 10, },
        { description: "  ", score: 20, },
        null,
        { description: "Two", score: 30, },
        { description: "Three", score: 40, },
      ],
    },);

    expect(parsePlan(raw, 2,),).toEqual({
      summary: valid.summary,
      priority: "normal",
      activities: [
        { description: "One", score: 10, },
        { description: "Two", score: 30, },
      ],
    },);
  });

  test("trims summary and description and caps both at 500 chars", () => {
    const raw = JSON.stringify({
      summary: "  " + "s".repeat(600,) + "  ",
      priority: "low",
      activities: [{ description: "  " + "d".repeat(600,) + "  ", score: 50, },],
    },);

    const parsed = parsePlan(raw, MAX_ACTIVITIES,);

    expect(parsed?.summary.length,).toBe(500,);
    expect(parsed?.summary,).toBe("s".repeat(500,),);
    expect(parsed?.activities[0]?.description.length,).toBe(500,);
    expect(parsed?.activities[0]?.description,).toBe("d".repeat(500,),);
  });

  test("defaults non-numeric scores to 50 and clamps/rounds numeric scores to 0..100", () => {
    const raw = JSON.stringify({
      ...valid,
      activities: [
        { description: "missing", },
        { description: "string", score: "80", },
        { description: "boolean", score: true, },
        { description: "high", score: 150, },
        { description: "low", score: -10, },
        { description: "round-down", score: 63.4, },
        { description: "round-up", score: 63.5, },
      ],
    },);

    const parsed = parsePlan(raw, 10,);

    expect(parsed?.activities,).toEqual([
      { description: "missing", score: 50, },
      { description: "string", score: 50, },
      { description: "boolean", score: 50, },
      { description: "high", score: 100, },
      { description: "low", score: 0, },
      { description: "round-down", score: 63, },
      { description: "round-up", score: 64, },
    ],);
  });
});

describe("fallbackPlan", () => {
  test("returns a state-independent plan when facts are null", () => {
    expect(fallbackPlan(null,),).toEqual({
      summary: "Hold position; not enough state to plan a richer day.",
      priority: PLAN_PRIORITIES.Normal,
      activities: [
        { description: "Keep to the usual haunts and mind local business.", score: 50, },
        { description: "Rest and observe the mood at the usual haunts.", score: 40, },
      ],
    },);
  });

  test("builds a routine plan from location and movement pattern", () => {
    const plan = fallbackPlan(facts({ movementPattern: "patrol", },),);

    expect(plan,).toEqual({
      summary: "Routine day around The Docks, keeping to the patrol pattern.",
      priority: PLAN_PRIORITIES.Normal,
      activities: [
        { description: "Keep to The Docks and mind local business.", score: 50, },
        { description: "Continue the patrol round out of The Docks.", score: 60, },
      ],
    },);
  });

  test("treats null and stationary movement patterns as rest days", () => {
    const noPattern = fallbackPlan(facts({ movementPattern: null, },),);
    const stationary = fallbackPlan(facts({ movementPattern: "stationary", },),);

    expect(noPattern.summary,).toBe("Routine day around The Docks.",);
    expect(noPattern.activities,).toEqual([
      { description: "Keep to The Docks and mind local business.", score: 50, },
      { description: "Rest and observe the mood at The Docks.", score: 40, },
    ],);

    expect(stationary.summary,).toBe("Routine day around The Docks.",);
    expect(stationary.activities[1] ?? null,).toEqual({
      description: "Rest and observe the mood at The Docks.",
      score: 40,
    },);
  });

  test("falls back locationName -> locationId -> the usual haunts", () => {
    expect(fallbackPlan(facts({ locationName: null, locationId: "loc-7", movementPattern: null, },),).summary,).toBe(
      "Routine day around loc-7.",
    );

    expect(fallbackPlan(facts({ locationName: null, locationId: null, movementPattern: null, },),).summary,).toBe(
      "Routine day around the usual haunts.",
    );
  });

  test("marks low health as urgent with high priority and score 80", () => {
    const atThreshold = fallbackPlan(facts({ health: 30, },),);
    const aboveThreshold = fallbackPlan(facts({ health: 31, },),);

    expect(atThreshold.priority,).toBe(PLAN_PRIORITIES.High,);
    expect(atThreshold.activities[0]?.score,).toBe(80,);
    expect(aboveThreshold.priority,).toBe(PLAN_PRIORITIES.Normal,);
    expect(aboveThreshold.activities[0]?.score,).toBe(50,);
  });

  test("marks hostile and afraid mental states as urgent", () => {
    expect(fallbackPlan(facts({ mentalState: "hostile", },),).priority,).toBe(PLAN_PRIORITIES.High,);
    expect(fallbackPlan(facts({ mentalState: "afraid", },),).priority,).toBe(PLAN_PRIORITIES.High,);
    expect(fallbackPlan(facts({ mentalState: "calm", },),).priority,).toBe(PLAN_PRIORITIES.Normal,);
  });

  test("does not treat null health as urgent", () => {
    expect(fallbackPlan(facts({ health: null, },),).priority,).toBe(PLAN_PRIORITIES.Normal,);
  });
});
