// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for approach classification and social-skill
 * prerequisite mapping (pure, no DB, no network).
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import {
  buildSkillLevels,
  classifyApproachCategory,
  SKILL_PRETTY,
  SOCIAL_SKILL_TO_CATEGORY,
} from "./classify";

/** Minimal Kysely stand-in returning canned `character_stats` and skill rows. */
function stubDb(
  stats: { cha?: number } | undefined,
  skills: readonly Record<string, unknown>[] = [],
): Kysely<DB> {
  return {
    selectFrom(table: string,) {
      const builder = {
        select: () => builder,
        selectAll: () => builder,
        where: () => builder,
        orderBy: () => builder,
        executeTakeFirst: async () => (table === "character_stats" ? stats : undefined),
        execute: async () => (table === "character_seduction_skills" ? skills : []),
      };

      return builder;
    },
  } as unknown as Kysely<DB>;
}

/** Shape a `character_seduction_skills` row for `getActorSkills`. */
function skillRow(category: string, name: string, level: number,): Record<string, unknown> {
  return {
    id: `${category}-${name}`,
    actor_id: "actor-1",
    skill_category: category,
    skill_name: name,
    level,
    xp: 0,
    xp_to_next: 100,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

const CANONICAL: Array<{ token: string; expected: string }> = [
  { token: "power exchange", expected: "power_exchange", },
  { token: "exhibitionism", expected: "exhibitionism", },
  { token: "voyeurism", expected: "voyeurism", },
  { token: "roleplay", expected: "roleplay", },
  { token: "sensation", expected: "sensation", },
  { token: "group", expected: "group", },
  { token: "taboo", expected: "taboo", },
  { token: "transformation", expected: "transformation", },
  { token: "worship", expected: "worship", },
  { token: "pet play", expected: "pet_play", },
  { token: "breeding", expected: "breeding", },
  { token: "pain play", expected: "pain_play", },
  { token: "bondage", expected: "bondage", },
  { token: "degradation", expected: "degradation", },
  { token: "praise", expected: "praise", },
];

const ALIASES: Array<{ token: string; expected: string }> = [
  { token: "be dominant", expected: "power_exchange", },
  { token: "submissive", expected: "power_exchange", },
  { token: "master", expected: "power_exchange", },
  { token: "mistress", expected: "power_exchange", },
  { token: "obey", expected: "power_exchange", },
  { token: "an exhibition", expected: "exhibitionism", },
  { token: "in public", expected: "exhibitionism", },
  { token: "watch me", expected: "exhibitionism", },
  { token: "voyeur", expected: "voyeurism", },
  { token: "watching", expected: "voyeurism", },
  { token: "spying", expected: "voyeurism", },
  { token: "role-play", expected: "roleplay", },
  { token: "pretend", expected: "roleplay", },
  { token: "costume", expected: "roleplay", },
  { token: "feather", expected: "sensation", },
  { token: "ice", expected: "sensation", },
  { token: "wax", expected: "sensation", },
  { token: "threesome", expected: "group", },
  { token: "orgy", expected: "group", },
  { token: "forbidden", expected: "taboo", },
  { token: "transform", expected: "transformation", },
  { token: "tf", expected: "transformation", },
  { token: "adore", expected: "worship", },
  { token: "devote", expected: "worship", },
  { token: "petplay", expected: "pet_play", },
  { token: "puppy", expected: "pet_play", },
  { token: "kitten", expected: "pet_play", },
  { token: "breed", expected: "breeding", },
  { token: "pregnant", expected: "breeding", },
  { token: "pain", expected: "pain_play", },
  { token: "spank", expected: "pain_play", },
  { token: "whip", expected: "pain_play", },
  { token: "flog", expected: "pain_play", },
  { token: "tie", expected: "bondage", },
  { token: "bound", expected: "bondage", },
  { token: "rope", expected: "bondage", },
  { token: "cuff", expected: "bondage", },
  { token: "serve", expected: "service", },
  { token: "massage", expected: "service", },
  { token: "degrade", expected: "degradation", },
  { token: "humiliation", expected: "degradation", },
  { token: "compliment", expected: "praise", },
  { token: "beautiful", expected: "praise", },
];

describe("classifyApproachCategory", () => {
  test("maps canonical category tokens case-insensitively", () => {
    for (const { token, expected, } of CANONICAL) {
      expect(classifyApproachCategory(token.toUpperCase(),),).toBe(expected as never,);
    }
  });

  test("maps each alias token case-insensitively", () => {
    for (const { token, expected, } of ALIASES) {
      expect(classifyApproachCategory(token.toUpperCase(),),).toBe(expected as never,);
    }
  });

  test("returns the first matching category in mapping order", () => {
    const cases: Array<{ input: string; expected: string }> = [
      { input: "public spanking", expected: "exhibitionism", },
      { input: "watching a whip", expected: "voyeurism", },
      { input: "roleplay with bondage ropes", expected: "roleplay", },
      { input: "pet play roleplay", expected: "roleplay", },
      { input: "worship and transform", expected: "transformation", },
      { input: "massage with humiliation", expected: "service", },
      // "service" contains the earlier sensation token "ice", so sensation wins.
      { input: "service", expected: "sensation", },
    ];

    for (const { input, expected, } of cases) {
      expect(classifyApproachCategory(input,),).toBe(expected as never,);
    }
  });

  test("returns undefined for unrecognised approaches", () => {
    for (const input of ["", "hello world", "a quiet evening", "cooking dinner",]) {
      expect(classifyApproachCategory(input,),).toBeUndefined();
    }
  });
});

describe("SKILL_PRETTY", () => {
  test("maps every social skill to its display label", () => {
    expect(SKILL_PRETTY,).toEqual({
      persuasion: "Persuasion",
      deception: "Deception",
      intimidation: "Intimidation",
      empathy: "Empathy",
      charisma: "Charisma",
      seduction: "Seduction",
    },);
  });
});

describe("SOCIAL_SKILL_TO_CATEGORY", () => {
  test("maps every social skill to its physical seduction category", () => {
    expect(SOCIAL_SKILL_TO_CATEGORY,).toEqual({
      persuasion: "communication",
      deception: "roleplay",
      intimidation: "dominance",
      empathy: "aftercare",
      charisma: "communication",
      seduction: "communication",
    },);
  });
});

describe("buildSkillLevels", () => {
  test("falls back to a CHA proxy of 10 when the actor has no stats row or skills", async () => {
    const levels = await buildSkillLevels(stubDb(undefined,), "actor-1", "foreplay",);

    expect(levels,).toEqual({
      persuasion: 10,
      deception: 10,
      intimidation: 10,
      empathy: 10,
      charisma: 10,
      seduction: 10,
    },);
  });

  test("treats a zero CHA stat as a real proxy value", async () => {
    const levels = await buildSkillLevels(stubDb({ cha: 0, },), "actor-1", "foreplay",);

    expect(levels.persuasion,).toBe(0,);
    expect(levels.charisma,).toBe(0,);
  });

  test("uses the CHA proxy for social skills without a mapped skill row", async () => {
    const levels = await buildSkillLevels(
      stubDb({ cha: 14, }, [
        skillRow("communication", "Small Talk", 6,),
        skillRow("roleplay", "Teasing", 2,),
        skillRow("dominance", "Commanding Presence", 4,),
        skillRow("aftercare", "Held Close", 1,),
      ],),
      "actor-1",
      "foreplay",
    );

    expect(levels,).toEqual({
      persuasion: 60,
      deception: 20,
      intimidation: 40,
      empathy: 10,
      charisma: 14,
      seduction: 14,
    },);
  });

  test("uses the communication skill for charisma and seduction on communication attempts", async () => {
    const levels = await buildSkillLevels(
      stubDb({ cha: 14, }, [skillRow("communication", "Small Talk", 6,),],),
      "actor-1",
      "communication",
    );

    expect(levels,).toEqual({
      persuasion: 60,
      deception: 14,
      intimidation: 14,
      empathy: 14,
      charisma: 60,
      seduction: 60,
    },);
  });

  test("yields zero charisma/seduction on communication attempts without a communication skill", async () => {
    const levels = await buildSkillLevels(
      stubDb({ cha: 14, }, [skillRow("roleplay", "Teasing", 2,),],),
      "actor-1",
      "communication",
    );

    expect(levels,).toEqual({
      persuasion: 14,
      deception: 20,
      intimidation: 14,
      empathy: 14,
      charisma: 0,
      seduction: 0,
    },);
  });

  test("uses the first skill returned per category", async () => {
    const levels = await buildSkillLevels(
      stubDb({ cha: 5, }, [
        skillRow("communication", "First", 3,),
        skillRow("communication", "Second", 7,),
      ],),
      "actor-1",
      "communication",
    );

    expect(levels.persuasion,).toBe(30,);
    expect(levels.charisma,).toBe(30,);
    expect(levels.seduction,).toBe(30,);
  });
});
