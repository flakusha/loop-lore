// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounds regression tests for world-state validation schemas. */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { LocationStateBody, NpcStateBody, WorldStateCreateBody, } from "./world-state";

describe("WorldStateCreateBody", () => {
  test("accepts a bounded description", () => {
    expect(Value.Check(WorldStateCreateBody, { description: "ok", },),).toBe(true,);
  });

  test("rejects an oversized description", () => {
    expect(Value.Check(WorldStateCreateBody, { description: "x".repeat(5001,), },),).toBe(false,);
  });
});

describe("NpcStateBody", () => {
  test("accepts a bounded mentalState and leaves JSON blobs permissive", () => {
    expect(
      Value.Check(NpcStateBody, {
        mentalState: "calm",
        knowledge: { any: ["shape"], },
        relationships: [1, 2, 3,],
        schedule: "free-form",
      },),
    ).toBe(true,);
  });

  test("rejects an oversized mentalState", () => {
    expect(Value.Check(NpcStateBody, { mentalState: "x".repeat(501,), },),).toBe(false,);
  });
});

describe("LocationStateBody", () => {
  test("accepts bounded string fields and leaves JSON blobs permissive", () => {
    expect(
      Value.Check(LocationStateBody, {
        description_override: "misty",
        atmosphere: "tense",
        time_of_day: "dusk",
        weather: "rain",
        npcsPresent: [{ id: "n1", },],
        itemsAvailable: { sword: 1, },
        hazards: ["pit",],
      },),
    ).toBe(true,);
  });

  test("rejects oversized string fields", () => {
    expect(Value.Check(LocationStateBody, { description_override: "x".repeat(5001,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { atmosphere: "x".repeat(501,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { time_of_day: "x".repeat(201,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { weather: "x".repeat(201,), },),).toBe(false,);
  });
});