/**
 * Skills Service Tests
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { type Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { ProficiencyLevel, SkillCategory, SkillsService, } from "./service";

describe("SkillsService", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };
  let service: SkillsService;
  let actorId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
    actorId = "actor-skills-1";
    await insertActors(db, "Skills Tester", { id: actorId, } as never,);
    service = new SkillsService(db,);
  },);

  afterAll(() => {
    sqlite.close();
  },);

  describe("enum values", () => {
    it("should have correct category values", () => {
      expect(SkillCategory.Combat,).toBe("combat",);
      expect(SkillCategory.Magic,).toBe("magic",);
      expect(SkillCategory.Crafting,).toBe("crafting",);
      expect(SkillCategory.Social,).toBe("social",);
      expect(SkillCategory.Exploration,).toBe("exploration",);
      expect(SkillCategory.Survival,).toBe("survival",);
      expect(SkillCategory.Knowledge,).toBe("knowledge",);
      expect(SkillCategory.Stealth,).toBe("stealth",);
    });

    it("should have correct proficiency values", () => {
      expect(ProficiencyLevel.Novice,).toBe("novice",);
      expect(ProficiencyLevel.Apprentice,).toBe("apprentice",);
      expect(ProficiencyLevel.Journeyman,).toBe("journeyman",);
      expect(ProficiencyLevel.Expert,).toBe("expert",);
      expect(ProficiencyLevel.Master,).toBe("master",);
      expect(ProficiencyLevel.Grandmaster,).toBe("grandmaster",);
    });
  });

  describe("DB round-trip", () => {
    it("creates, reads, and levels up a skill", async () => {
      const skill = await service.createSkill({
        actorId,
        name: "Swordplay",
        category: SkillCategory.Combat,
        description: "Melee weapon proficiency",
      },);

      expect(skill.id,).toBeTruthy();
      expect(skill.name,).toBe("Swordplay",);
      expect(skill.category,).toBe(SkillCategory.Combat,);
      expect(skill.level,).toBe(1,);
      expect(skill.proficiency,).toBe(ProficiencyLevel.Novice,);
      expect(skill.isLocked,).toBe(false,);

      const fetched = await service.getSkill(skill.id,);
      expect(fetched,).not.toBeNull();
      expect(fetched!.name,).toBe("Swordplay",);

      const actorSkills = await service.getActorSkills(actorId,);
      expect(actorSkills.some((s,) => s.id === skill.id),).toBe(true,);

      const xp = await service.addXp(skill.id, 150,);
      expect(xp.totalXp,).toBe(150,);
      expect(xp.newLevel,).toBeGreaterThan(1,);
      expect(xp.newProficiency,).toBe(ProficiencyLevel.Apprentice,);

      // Update + specialize round-trip
      const updated = await service.updateSkill(skill.id, { description: "Expert swordsman", },);
      expect(updated.description,).toBe("Expert swordsman",);

      await service.deleteSkill(skill.id,);
      expect(await service.getSkill(skill.id,),).toBeNull();
    });

    it("rejects negative and non-finite XP instead of storing NaN", async () => {
      const skill = await service.createSkill({ actorId, name: "Guarded", category: SkillCategory.Combat, },);

      await expect(service.addXp(skill.id, -50,),).rejects.toThrow();
      await expect(service.addXp(skill.id, Number.NaN,),).rejects.toThrow();
      await expect(service.addXp(skill.id, Number.POSITIVE_INFINITY,),).rejects.toThrow();

      const after = await service.getSkill(skill.id,);
      expect(after!.xp,).toBe(0,);
      expect(after!.level,).toBe(1,);

      await service.deleteSkill(skill.id,);
    });

    it("builds a skill tree from prerequisites", async () => {
      const base = await service.createSkill({ actorId, name: "Combat Basics", category: SkillCategory.Combat, },);
      const advanced = await service.createSkill({
        actorId,
        name: "Advanced Combat",
        category: SkillCategory.Combat,
        prerequisites: [base.id,],
      },);

      const tree = await service.buildSkillTree(actorId,);
      const baseNode = tree.find((n,) => n.skillId === base.id);
      expect(baseNode,).toBeDefined();
      expect(baseNode!.children.some((c,) => c.skillId === advanced.id),).toBe(true,);

      const prereq = await service.checkPrerequisites(actorId, [base.id,],);
      expect(prereq.met,).toBe(true,);

      await service.deleteSkill(base.id,);
      await service.deleteSkill(advanced.id,);
    });

    it("paginates actor skills with limit/offset", async () => {
      const created = await Promise.all([
        service.createSkill({ actorId, name: "Page A", category: SkillCategory.Combat, },),
        service.createSkill({ actorId, name: "Page B", category: SkillCategory.Combat, },),
        service.createSkill({ actorId, name: "Page C", category: SkillCategory.Combat, },),
      ],);

      try {
        const all = await service.getActorSkills(actorId,);
        const page = await service.getActorSkills(actorId, undefined, { limit: 2, offset: 1, },);
        expect(page.map((s,) => s.id),).toEqual(all.slice(1, 3,).map((s,) => s.id),);

        const byCategory = await service.getSkillsByCategory(
          actorId,
          SkillCategory.Combat,
          undefined,
          { limit: 1, },
        );

        expect(byCategory,).toHaveLength(1,);
      } finally {
        for (const skill of created) {
          await service.deleteSkill(skill.id,);
        }
      }
    });
  });
});
