// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for interaction modifier resolution.
 *
 * Covers the skill → ability mapping (case-insensitivity, unknown skills,
 * snake_case keys) and JSON parsing of persisted interaction modifiers.
 */

import { describe, expect, test, } from "bun:test";
import { getInteractionAbility, parseInteractionModifiers, } from "./modifiers";

describe("getInteractionAbility", () => {
  test("maps representative skills to their governing abilities", () => {
    expect(getInteractionAbility("athletics",),).toBe("str",);
    expect(getInteractionAbility("stealth",),).toBe("dex",);
    expect(getInteractionAbility("arcana",),).toBe("int",);
    expect(getInteractionAbility("perception",),).toBe("wis",);
    expect(getInteractionAbility("persuasion",),).toBe("cha",);
  });

  test("is case-insensitive", () => {
    expect(getInteractionAbility("STEALTH",),).toBe("dex",);
    expect(getInteractionAbility("Animal_Handling",),).toBe("wis",);
  });

  test("returns null for skills outside the mapping", () => {
    expect(getInteractionAbility("unknown_skill",),).toBeNull();
    expect(getInteractionAbility("",),).toBeNull();
    expect(getInteractionAbility("strength",),).toBeNull();
  });
});

describe("parseInteractionModifiers", () => {
  test("parses a JSON array of modifiers", () => {
    const value = JSON.stringify([{ source: "ability.dex", value: 2, },],);
    expect(parseInteractionModifiers(value,),).toEqual([{ source: "ability.dex", value: 2, },],);
  });

  test("returns an empty array for null and empty-string storage", () => {
    expect(parseInteractionModifiers(null,),).toEqual([],);
    expect(parseInteractionModifiers("",),).toEqual([],);
  });

  test("falls back to an empty array for malformed JSON and non-arrays", () => {
    expect(parseInteractionModifiers("{not json",),).toEqual([],);
    expect(parseInteractionModifiers(JSON.stringify({ source: "x", },),),).toEqual([],);
    expect(parseInteractionModifiers("42",),).toEqual([],);
  });
});
