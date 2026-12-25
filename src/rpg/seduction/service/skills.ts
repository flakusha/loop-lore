// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type {
  SeductionSkillCategory,
} from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import { getLogger, } from "../../../logger";
import { uid, } from "../../../utils";
import { LevelServiceError, } from "../../level/types";
import { rowToSkill, } from "./helpers";
import type { SeductionSkill, } from "./types";

/** Maximum skill level. */
const MAX_SKILL_LEVEL = 100;

/** CAS attempts for one skill-XP write — same microtask-brief rationale as the sheet CAS. */
// ponytail: fixed bound, not backoff
const MAX_SKILL_CAS_ATTEMPTS = 10;

/**
 * XP required per skill level (scales quadratically).
 * @param level
 */
function xpForLevel(level: number,): number {
  return Math.floor(50 * level * (1 + level * 0.1),);
}

/**
 * Get or create a seduction skill for an actor.
 * @param db
 * @param actorId
 * @param category
 * @param name
 * @returns {Promise<SeductionSkill>}
 */
export async function getSkill(
  db: Kysely<DB>,
  actorId: string,
  category: SeductionSkillCategory,
  name: string,
): Promise<SeductionSkill> {
  const row = await db
    .selectFrom("character_seduction_skills",)
    .where("actor_id", "=", actorId,)
    .where("skill_category", "=", category,)
    .where("skill_name", "=", name,)
    .selectAll()
    .executeTakeFirst();

  if (row) {
    return rowToSkill(row,);
  }

  // Create level 1 skill. A concurrent first-touch wins the
  // (actor, category, name) unique key instead — re-read their row.
  const now = new Date().toISOString();
  const id = uid();

  try {
    await db
      .insertInto("character_seduction_skills",)
      .values({
        id,
        actor_id: actorId,
        skill_category: category,
        skill_name: name,
        level: 1,
        xp: 0,
        xp_to_next: xpForLevel(1,),
        created_at: now,
        updated_at: now,
      },)
      .execute();
  } catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    const message = cause instanceof Error ? cause.message : String(cause ?? "",);
    const lostRace = code === "SQLITE_CONSTRAINT_UNIQUE" || /UNIQUE constraint failed/.test(message,);
    if (!lostRace) { throw cause; }
    const winner = await db
      .selectFrom("character_seduction_skills",)
      .where("actor_id", "=", actorId,)
      .where("skill_category", "=", category,)
      .where("skill_name", "=", name,)
      .selectAll()
      .executeTakeFirst();

    if (winner) { return rowToSkill(winner,); }
    throw cause;
  }

  return {
    id,
    actorId,
    category,
    name,
    level: 1,
    xp: 0,
    xpToNext: xpForLevel(1,),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Award XP to a seduction skill and level up if threshold reached.
 * @throws {LevelServiceError} if the amount is not a finite non-negative number
 */
export async function awardXp(
  db: Kysely<DB>,
  actorId: string,
  category: SeductionSkillCategory,
  name: string,
  amount: number,
): Promise<{ leveled: boolean; newLevel: number }> {
  // BUG-addxp fix: reject before getSkill so invalid amounts leave no writes.
  // Finite + non-negative only (fractions allowed — matches the skill-XP
  // pipeline in skills/service/progression.ts, unlike character LevelService).
  if (typeof amount !== "number" || !Number.isFinite(amount,) || amount < 0) {
    throw new LevelServiceError(
      `Invalid XP amount ${String(amount,)}: must be a finite, non-negative number`,
      "invalid_amount",
    );
  }

  for (let attempt = 1; attempt <= MAX_SKILL_CAS_ATTEMPTS; attempt++) {
    const skill = await getSkill(db, actorId, category, name,);
    const newXp = skill.xp + amount;

    if (newXp < skill.xpToNext) {
      // No level up — just update XP
      const now = new Date().toISOString();
      const written = await db
        .updateTable("character_seduction_skills",)
        .set({ xp: newXp, updated_at: now, },)
        .where("id", "=", skill.id,)
        .where("xp", "=", skill.xp,)
        .where("level", "=", skill.level,)
        .executeTakeFirst();

      if (Number(written.numUpdatedRows,) > 0) {
        return { leveled: false, newLevel: skill.level, };
      }

      continue;
    }

    // Level up — loop for multi-level overflow
    let newLevel = skill.level;
    let overflowXp = newXp;
    while (newLevel < MAX_SKILL_LEVEL && overflowXp >= xpForLevel(newLevel,)) {
      overflowXp -= xpForLevel(newLevel,);
      newLevel++;
    }

    const now = new Date().toISOString();

    const leveled = await db
      .updateTable("character_seduction_skills",)
      .set({
        level: newLevel,
        xp: overflowXp,
        xp_to_next: xpForLevel(newLevel,),
        updated_at: now,
      },)
      .where("id", "=", skill.id,)
      .where("xp", "=", skill.xp,)
      .where("level", "=", skill.level,)
      .executeTakeFirst();

    if (Number(leveled.numUpdatedRows,) === 0) {
      continue;
    }

    const log = getLogger().child({ module: "seduction", },);
    log.info(`Seduction skill ${name} leveled up: ${skill.level}→${newLevel}`,);

    return { leveled: true, newLevel, };
  }

  throw new LevelServiceError(
    `character_seduction_skills for actor ${actorId} changed under a concurrent award`,
    "concurrent_update",
  );
}

/**
 * Get all seduction skills for an actor.
 * @param db
 * @param actorId
 * @returns {Promise<SeductionSkill[]>}
 */
export async function getActorSkills(db: Kysely<DB>, actorId: string,): Promise<SeductionSkill[]> {
  const rows = await db
    .selectFrom("character_seduction_skills",)
    .where("actor_id", "=", actorId,)
    .orderBy("skill_category", "asc",)
    .orderBy("skill_name", "asc",)
    .selectAll()
    .execute();

  return Array.from(rows, (r,) => rowToSkill(r,),);
}
