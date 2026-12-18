// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, Updateable, } from "kysely";
import type { DB, } from "../../../db";
import type { SkillLockState, } from "../../../db/enums";
import { jsonStringifyOr, } from "../../../utils";
import { type ListWindowOpts, resolveListWindow, } from "../../shared/rpg-service-utils";
import { getLog, rowToSkill, } from "./helpers";
import type {
  CreateSkillInput,
  Skill,
  SkillCategory,
  UpdateSkillInput,
} from "./types";
import { ProficiencyLevel, } from "./types";

/**
 * Create a new skill for an actor
 * @param db
 * @param input
 * @returns {Promise<Skill>}
 */
export async function createSkill(db: Kysely<DB>, input: CreateSkillInput,): Promise<Skill> {
  const now = new Date().toISOString();
  const id: string = crypto.randomUUID();

  // Per `.plan/epics/epic-character-growth.md` D10: story-driven
  // acquisitions set `acquisition_source='story'` and `acquired_at=now`;
  // config-seeded baseline skills leave them at their defaults (NULL +
  // 'baseline'). The caller chooses via `input.acquisitionSource` and
  // `input.acquiredAt` / `input.acquisitionReason`.
  const acquisitionSource = input.acquisitionSource ?? "baseline";
  const skillData = {
    id,
    actor_id: input.actorId,
    world_id: input.worldId ?? null,
    name: input.name,
    category: input.category,
    description: input.description ?? null,
    level: input.level ?? 1,
    xp: 0,
    proficiency: input.proficiency ?? ProficiencyLevel.Novice,
    specialization: null,
    lock_state: "unlocked" as SkillLockState,
    prerequisites: jsonStringifyOr(input.prerequisites ?? [],),
    metadata: jsonStringifyOr(input.metadata ?? {},),
    created_at: now,
    updated_at: now,
    acquired_at: input.acquiredAt ?? (acquisitionSource === "story" ? now : null),
    acquisition_reason: input.acquisitionReason ?? null,
    acquisition_source: acquisitionSource,
  };

  await db.insertInto("character_skills",).values(skillData,).execute();

  getLog().info("Skill created", { id, actorId: input.actorId, name: input.name, },);

  return rowToSkill(skillData,);
}

/**
 * Get a skill by ID
 * @param db
 * @param skillId
 * @returns {Promise<Skill | null>}
 */
export async function getSkill(db: Kysely<DB>, skillId: string,): Promise<Skill | null> {
  const row = await db
    .selectFrom("character_skills",)
    .where("id", "=", skillId,)
    .selectAll()
    .executeTakeFirst();

  return row ? rowToSkill(row,) : null;
}

/**
 * Get all skills for an actor
 * @param db
 * @param actorId
 * @param worldId
 * @param opts - Optional limit/offset window.
 * @returns {Promise<Skill[]>}
 */
export async function getActorSkills(
  db: Kysely<DB>,
  actorId: string,
  worldId?: string,
  opts?: ListWindowOpts,
): Promise<Skill[]> {
  let query = db
    .selectFrom("character_skills",)
    .where("actor_id", "=", actorId,)
    .orderBy("category", "asc",)
    .orderBy("name", "asc",)
    .orderBy("id", "asc",);

  if (worldId) {
    query = query.where("world_id", "=", worldId,);
  }

  const { limit, offset, } = resolveListWindow(opts,);
  const rows = await query.limit(limit,).offset(offset,).selectAll().execute();
  return Array.from(rows, (row,) => rowToSkill(row,),);
}

/**
 * Get skills by category for an actor
 * @param db
 * @param actorId
 * @param category
 * @param worldId
 * @param opts - Optional limit/offset window.
 * @returns {Promise<Skill[]>}
 */
export async function getSkillsByCategory(
  db: Kysely<DB>,
  actorId: string,
  category: SkillCategory,
  worldId?: string,
  opts?: ListWindowOpts,
): Promise<Skill[]> {
  let query = db
    .selectFrom("character_skills",)
    .where("actor_id", "=", actorId,)
    .where("category", "=", category,)
    .orderBy("level", "desc",)
    .orderBy("id", "asc",);

  if (worldId) {
    query = query.where("world_id", "=", worldId,);
  }

  const { limit, offset, } = resolveListWindow(opts,);
  const rows = await query.limit(limit,).offset(offset,).selectAll().execute();
  return Array.from(rows, (row,) => rowToSkill(row,),);
}

/**
 * Update a skill
 * @param db
 * @param skillId
 * @param input
 * @returns {Promise<Skill>}
 */
export async function updateSkill(db: Kysely<DB>, skillId: string, input: UpdateSkillInput,): Promise<Skill> {
  const now = new Date().toISOString();
  const updates: Updateable<DB["character_skills"]> = {
    updated_at: now,
  };

  if (input.name !== undefined) { updates.name = input.name; }
  if (input.description !== undefined) { updates.description = input.description; }
  if (input.category !== undefined) { updates.category = input.category; }
  if (input.specialization !== undefined) { updates.specialization = input.specialization; }
  if (input.metadata !== undefined) { updates.metadata = jsonStringifyOr(input.metadata,); }

  await db
    .updateTable("character_skills",)
    .set(updates,)
    .where("id", "=", skillId,)
    .execute();

  return (await getSkill(db, skillId,))!;
}

/**
 * Delete a skill
 * @param db
 * @param skillId
 * @returns {Promise<void>}
 */
export async function deleteSkill(db: Kysely<DB>, skillId: string,): Promise<void> {
  await db
    .deleteFrom("character_skills",)
    .where("id", "=", skillId,)
    .execute();
}
