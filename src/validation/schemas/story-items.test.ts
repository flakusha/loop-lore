// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { StoryItemInstanceUpdateBody, } from "./story-items";

describe("StoryItemInstanceUpdateBody", () => {
  test("accepts quantity, visibility, and durability patches", () => {
    expect(Value.Check(StoryItemInstanceUpdateBody, { quantity: 3, },)).toBe(true,);
    expect(Value.Check(StoryItemInstanceUpdateBody, { visibility: "hidden", },)).toBe(true,);
    expect(Value.Check(StoryItemInstanceUpdateBody, { currentDurability: 0, },)).toBe(true,);
  });

  test("accepts an empty patch (emptiness is a service-level 400, not schema)", () => {
    expect(Value.Check(StoryItemInstanceUpdateBody, {},)).toBe(true,);
  });

  test("rejects non-integer quantity and durability", () => {
    expect(Value.Check(StoryItemInstanceUpdateBody, { quantity: 1.5, },)).toBe(false,);
    expect(Value.Check(StoryItemInstanceUpdateBody, { currentDurability: "ten", },)).toBe(false,);
  });

  test("rejects visibility values outside the visible/hidden union", () => {
    expect(Value.Check(StoryItemInstanceUpdateBody, { visibility: "gone", },)).toBe(false,);
  });
});
