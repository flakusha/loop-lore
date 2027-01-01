// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for skill level/proficiency thresholds and the
 * database row mapper (pure, no DB).
 */
import { describe, expect, test, } from "bun:test";
import type { Selectable, } from "kysely";
import type { CharacterSkills, } from "../../../db/schema";
import { calculateLevel, calculateProficiency, rowToSkill, } from "./helpers";

/** Build a complete `character_skills` row with optional overrides. */
function row(overrides: Partial<Selectable<CharacterSkills>> = {},): Selectable<CharacterSkills> {
  return {
    id: "skill-1",
    actor_id: "actor-1",
    world_id: "world-1",
    name: "Swordsmanship",
    category: "combat",
    description: "Blade work",
    level: 4,
    xp: 450,
    proficiency: "journeyman",
    specialization: "longsword",
    lock_state: "locked",
    prerequisites: '["skill-0"]',
    metadata: '{"source":"story"}',
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    acquired_at: null,
    acquisition_reason: null,
    acquisition_source: "story",
    ...overrides,
  };
}

describe("calculateLevel", () => {
  test("follows the quadratic xp curve at boundary values", () => {
    const cases: Array<[number, number,]> = [
      [0, 1,],
      [49, 1,],
      [50, 2,],
      [99, 2,],
      [100, 2,],
      [199, 2,],
      [200, 3,],
      [299, 3,],
      [300, 3,],
      [449, 3,],
      [450, 4,],
      [599, 4,],
      [600, 4,],
      [799, 4,],
      [800, 5,],
      [999, 5,],
      [1000, 5,],
      [1249, 5,],
      [1250, 6,],
      [1499, 6,],
      [1500, 6,],
      [5000, 11,],
    ];

    for (const [xp, expected,] of cases) {
      expect(calculateLevel(xp,),).toBe(expected,);
    }
  });
});

describe("calculateProficiency", () => {
  test("maps xp to proficiency at each threshold boundary", () => {
    const cases: Array<[number, string,]> = [
      [0, "novice",],
      [99, "novice",],
      [100, "apprentice",],
      [299, "apprentice",],
      [300, "journeyman",],
      [599, "journeyman",],
      [600, "expert",],
      [999, "expert",],
      [1000, "master",],
      [1499, "master",],
      [1500, "grandmaster",],
      [99999, "grandmaster",],
    ];

    for (const [xp, expected,] of cases) {
      expect(calculateProficiency(xp,),).toBe(expected as never,);
    }
  });
});

describe("rowToSkill", () => {
  test("maps snake_case columns and JSON fields", () => {
    expect(rowToSkill(row(),),).toEqual({
      id: "skill-1",
      actorId: "actor-1",
      worldId: "world-1",
      name: "Swordsmanship",
      category: "combat",
      description: "Blade work",
      level: 4,
      xp: 450,
      proficiency: "journeyman",
      specialization: "longsword",
      isLocked: true,
      prerequisites: ["skill-0",],
      metadata: { source: "story", },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    },);
  });

  test("maps unlocked lock_state and nullable columns", () => {
    const skill = rowToSkill(row({
      lock_state: "unlocked",
      world_id: null,
      description: null,
      specialization: null,
      prerequisites: "[]",
      metadata: "{}",
    },),);

    expect(skill.worldId,).toBeNull();
    expect(skill.description,).toBeNull();
    expect(skill.specialization,).toBeNull();
    expect(skill.isLocked,).toBe(false,);
    expect(skill.prerequisites,).toEqual([],);
    expect(skill.metadata,).toEqual({},);
  });

  test("falls back to empty arrays/objects for malformed or non-string JSON", () => {
    const malformed = rowToSkill(row({ prerequisites: "{not json", metadata: "", },),);
    expect(malformed.prerequisites,).toEqual([],);
    expect(malformed.metadata,).toEqual({},);

    const legacy = rowToSkill(row({
      prerequisites: null as unknown as string,
      metadata: undefined as unknown as string,
    },),);

    expect(legacy.prerequisites,).toEqual([],);
    expect(legacy.metadata,).toEqual({},);
  });
});
