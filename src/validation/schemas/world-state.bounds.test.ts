// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounds regression tests for world-state validation schemas. */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { LocationStateBody, NpcStateBody, WorldStateCreateBody, } from "./world-state";

const UUID = "11111111-1111-4111-8111-111111111111";

/**
 * Record-shaped JSON blob with `count` properties.
 * @param count
 */
function keyed(count: number,): Record<string, unknown> {
  return Object.fromEntries(
    Array.from({ length: count, }, (_, i,) => [`k${i}`, { fact: "f", },],),
  );
}

/**
 * String-list JSON blob with `count` items of `length` characters.
 * @param count
 * @param length
 */
function listed(count: number, length = 1,): string[] {
  return Array.from({ length: count, }, () => "x".repeat(length,),);
}

describe("WorldStateCreateBody", () => {
  test("accepts a bounded description", () => {
    expect(Value.Check(WorldStateCreateBody, { description: "ok", },),).toBe(true,);
  });

  test("rejects an oversized description", () => {
    expect(Value.Check(WorldStateCreateBody, { description: "x".repeat(5001,), },),).toBe(false,);
  });

  test("accepts UUID turn and message ids", () => {
    expect(Value.Check(WorldStateCreateBody, { turnId: UUID, messageId: UUID, },),).toBe(true,);
  });

  test("rejects non-UUID turn and message ids", () => {
    expect(Value.Check(WorldStateCreateBody, { turnId: "turn-1", },),).toBe(false,);
    expect(Value.Check(WorldStateCreateBody, { messageId: "m".repeat(300,), },),).toBe(false,);
  });
});

describe("NpcStateBody", () => {
  test("accepts record-shaped JSON blobs", () => {
    expect(
      Value.Check(NpcStateBody, {
        mentalState: "calm",
        knowledge: { rumor: { fact: "x", confidence: 0.5, source: "s", }, },
        relationships: { friend: 5, },
        schedule: { movementPattern: "patrol", targetLocationId: UUID, },
      },),
    ).toBe(true,);
  });

  test("accepts JSON blobs at the 256-property cap", () => {
    expect(
      Value.Check(NpcStateBody, {
        knowledge: keyed(256,),
        relationships: keyed(256,),
        schedule: keyed(256,),
      },),
    ).toBe(true,);
  });

  test("rejects JSON blobs above the property cap", () => {
    expect(Value.Check(NpcStateBody, { knowledge: keyed(257,), },),).toBe(false,);
    expect(Value.Check(NpcStateBody, { relationships: keyed(257,), },),).toBe(false,);
    expect(Value.Check(NpcStateBody, { schedule: keyed(257,), },),).toBe(false,);
  });

  test("rejects non-object JSON blobs", () => {
    for (const field of ["knowledge", "relationships", "schedule",]) {
      expect(Value.Check(NpcStateBody, { [field]: [1, 2, 3,], },),).toBe(false,);
      expect(Value.Check(NpcStateBody, { [field]: "free-form", },),).toBe(false,);
      expect(Value.Check(NpcStateBody, { [field]: 42, },),).toBe(false,);
      expect(Value.Check(NpcStateBody, { [field]: null, },),).toBe(false,);
    }
  });

  test("rejects an oversized mentalState", () => {
    expect(Value.Check(NpcStateBody, { mentalState: "x".repeat(501,), },),).toBe(false,);
  });
});

describe("LocationStateBody", () => {
  test("accepts string-list JSON blobs", () => {
    expect(
      Value.Check(LocationStateBody, {
        description_override: "misty",
        atmosphere: "tense",
        time_of_day: "dusk",
        weather: "rain",
        npcsPresent: ["goblin",],
        itemsAvailable: ["sword",],
        hazards: ["pit",],
      },),
    ).toBe(true,);
  });

  test("accepts string lists at the 200-item and 255-char caps", () => {
    expect(
      Value.Check(LocationStateBody, {
        npcsPresent: listed(200, 255,),
        itemsAvailable: listed(200, 255,),
        hazards: listed(200, 255,),
      },),
    ).toBe(true,);
  });

  test("rejects string lists above the item cap", () => {
    expect(Value.Check(LocationStateBody, { npcsPresent: listed(201,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { itemsAvailable: listed(201,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { hazards: listed(201,), },),).toBe(false,);
  });

  test("rejects string list items above the length cap", () => {
    expect(Value.Check(LocationStateBody, { npcsPresent: listed(1, 256,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { itemsAvailable: listed(1, 256,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { hazards: listed(1, 256,), },),).toBe(false,);
  });

  test("rejects non-string items and non-list blobs", () => {
    expect(Value.Check(LocationStateBody, { npcsPresent: [{ id: "n1", },], },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { itemsAvailable: { sword: 1, }, },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { hazards: "pit", },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { hazards: null, },),).toBe(false,);
  });

  test("rejects oversized string fields", () => {
    expect(Value.Check(LocationStateBody, { description_override: "x".repeat(5001,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { atmosphere: "x".repeat(501,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { time_of_day: "x".repeat(201,), },),).toBe(false,);
    expect(Value.Check(LocationStateBody, { weather: "x".repeat(201,), },),).toBe(false,);
  });
});