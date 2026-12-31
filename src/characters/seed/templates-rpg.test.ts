// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character-template RPG sheet seeding tests
 * (TASK-character-config-skills-professions): baseline skills and starting
 * professions created at seed time, idempotent on re-seed, world-less
 * professions stored with NULL world_id (095 invariant).
 *
 * Resource contract (parallel-safe): every test owns its own ephemeral
 * sqlite (`createTestDb()` per test — unique tmp path, no ports) and
 * destroys it in a `finally` block, so failed tests cannot leak into
 * siblings. No shared globals, no ordering dependence — each test passes
 * alone and in any order.
 */
import { describe, expect, test, } from "bun:test";
import type { CharactersConfig, } from "../../config/schema";
import { createLogger, } from "../../logger";
import { captureWarnings, } from "../../test-utils/capture-warnings";
import { createTestDb, } from "../../test-utils/create-test-db";
import { seedCharacterTemplates, } from ".";

const CONFIG: CharactersConfig = {
  enabled: true,
  templates: [
    {
      id: "tpl-rpg-seeded",
      name: "RPG Seeded Sage",
      description: "Template with declared skills and professions",
      skills: [
        { name: "Lore Mastery", category: "knowledge", level: 60, proficiency: "expert", },
        { name: "Arcana", category: "magic", level: 35, proficiency: "journeyman", },
      ],
      professions: [
        {
          discipline: "enchanting",
          level: 30,
          specializations: [
            { name: "Rune Weaving", bonusType: "quality", bonusValue: 5, },
          ],
        },
      ],
    },
  ],
};

describe("seedCharacterTemplates — RPG sheets", () => {
  test("seeds declared skills and professions for the created actor", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);

      const result = await seedCharacterTemplates(db, CONFIG,);
      expect(result.created,).toBe(1,);
      expect(result.errors,).toEqual([],);

      const actor = await db.selectFrom("actors",).select("id",)
        .where("display_name", "=", "RPG Seeded Sage",).executeTakeFirst();

      expect(actor,).toBeDefined();
      const actorId = actor!.id;

      const skills = await db.selectFrom("character_skills",).selectAll()
        .where("actor_id", "=", actorId,).orderBy("name",).execute();

      expect(skills.map(s => s.name),).toEqual(["Arcana", "Lore Mastery",],);
      const lore = skills.find(s => s.name === "Lore Mastery")!;
      expect(lore.level,).toBe(60,);
      expect(lore.proficiency,).toBe("expert",);
      expect(lore.acquisition_source,).toBe("config",);

      const professions = await db.selectFrom("professions",).selectAll()
        .where("actor_id", "=", actorId,).execute();

      expect(professions,).toHaveLength(1,);
      expect(professions[0]!.discipline,).toBe("enchanting",);
      expect(professions[0]!.level,).toBe(30,);
      expect(professions[0]!.title,).toBe("journeyman",);
      // Invariant (095): template professions are world-less → NULL world_id,
      // never a sentinel string that would violate the worlds FK.
      expect(professions[0]!.world_id,).toBeNull();

      const specs = await db.selectFrom("profession_specializations",).selectAll()
        .where("profession_id", "=", professions[0]!.id,).execute();

      expect(specs,).toHaveLength(1,);
      expect(specs[0]!.name,).toBe("Rune Weaving",);
    } finally {
      await db.destroy();
    }
  });

  test("re-seed never duplicates rpg rows (idempotent by actor+discipline)", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);

      const first = await seedCharacterTemplates(db, CONFIG,);
      expect(first.created,).toBe(1,);

      // Re-run against the SAME database simulates a re-seed after partial
      // failure: the actor exists, so the whole template is skipped.
      const reseeded = await seedCharacterTemplates(db, CONFIG,);
      expect(reseeded.created,).toBe(0,);
      expect(reseeded.skipped,).toBe(1,);

      const skillCount = await db.selectFrom("character_skills",)
        .where("name", "=", "Lore Mastery",)
        .select((eb,) => eb.fn.countAll<number>().as("n",)).executeTakeFirst();

      expect(Number(skillCount!.n,),).toBe(1,);
      const profCount = await db.selectFrom("professions",)
        .where("discipline", "=", "enchanting",)
        .select((eb,) => eb.fn.countAll<number>().as("n",)).executeTakeFirst();

      expect(Number(profCount!.n,),).toBe(1,);
    } finally {
      await db.destroy();
    }
  });

  test("invalid discipline surfaces as a seed error, not a silent row", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);

      const bad: CharactersConfig = {
        enabled: true,
        templates: [{
          name: "Bad Discipline",
          description: "Template with an invalid profession",
          professions: [{ discipline: "sorcery", },],
        },],
      };

      const result = await seedCharacterTemplates(db, bad,);
      expect(result.created,).toBe(0,);
      expect(result.errors.length,).toBeGreaterThan(0,);
      expect(result.errors.join(" ",),).toContain("unknown discipline",);
    } finally {
      await db.destroy();
    }
  });
});

describe("seedCharacterTemplates — canonical optional fields", () => {
  test("persists five canonical fields without a dropped-key warning", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);

      const canonical: CharactersConfig = {
        enabled: true,
        templates: [{
          id: "tpl-canonical-fields",
          name: "Canonical Fields Sage",
          description: "Template with canonical optional fields",
          alternate_greetings: ["x",],
          creator_notes: "Author note",
          character_version: "1.2.3",
          growth_mode: "static",
          llm_assist_enabled: true,
        },],
      };

      const warnings = await captureWarnings(async () => {
        const result = await seedCharacterTemplates(db, canonical,);
        expect(result.created,).toBe(1,);
        expect(result.errors,).toEqual([],);
      }, /unknown key|dropped|TemplateConfigWarning/i,);

      expect(warnings,).toEqual([],);

      const actor = await db.selectFrom("actors",)
        .select(["alternate_greetings", "creator_notes", "character_version", "growth_mode", "llm_assist_enabled",],)
        .where("display_name", "=", "Canonical Fields Sage",)
        .executeTakeFirst();

      expect(actor,).toBeDefined();
      expect(actor!.alternate_greetings,).toBe('["x"]',);
      expect(actor!.creator_notes,).toBe("Author note",);
      expect(actor!.character_version,).toBe("1.2.3",);
      expect(actor!.growth_mode,).toBe("static",);
      expect(actor!.llm_assist_enabled,).toBe(1,);
    } finally {
      await db.destroy();
    }
  });
});

describe("seedCharacterTemplates — stat block + internal traits", () => {
  const EXTRAS: CharactersConfig = {
    enabled: true,
    templates: [{
      id: "tpl-canonical-extras",
      name: "Extras Sage",
      description: "Template with stats and internal traits",
      stats: { str: 14, cha: 15, hp: 24, max_hp: 24, ac: 12, },
      internal_traits: {
        aspirations: [{ goal: "Restore the watch", visibility: "open", priority: "high", progress: 10, },],
        moral_disposition: { lawful_chaotic: 40, good_evil: 20, },
        coping: { stress_response: "paces and plans", },
        voice: { verbal_tics: ["by the old road",], humor_style: "dry", },
        visibility: ["aspirations", "voice",],
      },
    },],
  };

  test("seeds stat block and internal traits; re-seed adds no duplicate rows", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);
      const first = await seedCharacterTemplates(db, EXTRAS,);
      expect(first.created,).toBe(1,);
      expect(first.errors,).toEqual([],);
      const reseeded = await seedCharacterTemplates(db, EXTRAS,);
      expect(reseeded.skipped,).toBe(1,);

      const statsRows = await db.selectFrom("character_stats",).selectAll().execute();
      expect(statsRows,).toHaveLength(1,);
      expect(statsRows[0]!.str,).toBe(14,);
      expect(statsRows[0]!.cha,).toBe(15,);
      expect(statsRows[0]!.hp,).toBe(24,);
      expect(statsRows[0]!.ac,).toBe(12,);

      const traitRows = await db.selectFrom("character_internal_traits",).selectAll().execute();
      expect(traitRows,).toHaveLength(1,);
      const moral = JSON.parse(traitRows[0]!.moral_disposition,) as { lawful_chaotic: number };
      expect(moral.lawful_chaotic,).toBe(40,);
      const aspirations = JSON.parse(traitRows[0]!.aspirations,) as { goal: string; visibility: string }[];
      expect(aspirations[0]!.goal,).toBe("Restore the watch",);
      expect(aspirations[0]!.visibility,).toBe("open",);
      const voice = JSON.parse(traitRows[0]!.voice_patterns,) as { verbal_tics: string[] };
      expect(voice.verbal_tics,).toEqual(["by the old road",],);
    } finally {
      await db.destroy();
    }
  });

  test("unknown aspiration visibility surfaces as a seed error", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);
      const bad: CharactersConfig = {
        enabled: true,
        templates: [{
          id: "tpl-bad-aspiration",
          name: "Bad Aspiration",
          description: "Invalid aspiration visibility",
          internal_traits: { aspirations: [{ goal: "G", visibility: "loud", },], },
        },],
      };

      const result = await seedCharacterTemplates(db, bad,);
      expect(result.errors.join(" ",),).toMatch(/unknown visibility loud/,);
      const traitRows = await db.selectFrom("character_internal_traits",).selectAll().execute();
      expect(traitRows,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });
});
