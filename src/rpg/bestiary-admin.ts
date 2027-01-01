// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bestiary administrative mutations: template update/delete and convergent
 * force-spawn / force-cull of placed spawns, with an audit entry in
 * `log_entries`. Uses the shipped `monster_templates` / `monster_spawns`
 * substrate (no migration).
 */
import type { Kysely, UpdateObject, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { MonsterAlignment, MonsterCategory, MonsterDifficulty, MonsterSize, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { withTransaction, } from "../db/transaction";
import { jsonStringifyOr, uid, } from "../utils";
import type { LootEntry, MonsterTemplateRow, } from "./bestiary-types";

/** Editable columns of a world-scoped monster template. `worldId` is immutable. */
export interface MonsterTemplatePatch {
  name?: string;
  category?: MonsterCategory;
  subcategory?: string | null;
  size?: MonsterSize;
  alignment?: MonsterAlignment;
  difficulty?: MonsterDifficulty;
  stats?: Record<string, number>;
  lootTable?: LootEntry[];
  territorial?: boolean;
  nocturnal?: boolean;
  packSize?: number;
  behavior?: Record<string, number>;
}

export interface UpdateMonsterTemplateOptions {
  db: Kysely<DB>;
  worldId: string;
  templateId: string;
  patch: MonsterTemplatePatch;
  now: Date;
}

export interface DeleteMonsterTemplateOptions {
  db: Kysely<DB>;
  worldId: string;
  templateId: string;
}

export interface ConvergeSpawnsOptions {
  db: Kysely<DB>;
  worldId: string;
  locationId: string;
  templateId: string;
  targetCount: number;
  now: Date;
  userId: string;
  reason: string;
  action: "bestiary.force_spawn" | "bestiary.force_cull";
}

export interface ConvergeSpawnsResult {
  before: number;
  after: number;
  inserted: number;
  deleted: number;
}

/**
 * Update a world-owned template in place; global (`world_id IS NULL`) and
 * foreign-world templates are not editable through a world route.
 * @returns the updated row, or null when no editable template matches
 * @throws {Error} When `patch.name` is blank
 */
export async function updateMonsterTemplate(
  options: UpdateMonsterTemplateOptions,
): Promise<MonsterTemplateRow | null> {
  const { db, worldId, templateId, patch, now, } = options;
  if (patch.name !== undefined && patch.name.trim() === "") {
    throw new Error("updateMonsterTemplate: name must not be blank",);
  }

  const existing = await db
    .selectFrom("monster_templates",)
    .selectAll()
    .where("id", "=", templateId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!existing) { return null; }

  const values: UpdateObject<DB, "monster_templates", "monster_templates"> = {
    name: patch.name ?? existing.name,
    category: patch.category ?? existing.category,
    subcategory: patch.subcategory !== undefined ? patch.subcategory : existing.subcategory,
    size: patch.size ?? existing.size,
    alignment: patch.alignment ?? existing.alignment,
    difficulty: patch.difficulty ?? existing.difficulty,
    stats: patch.stats !== undefined ? jsonStringifyOr(patch.stats,) : existing.stats,
    loot_table: patch.lootTable !== undefined ? jsonStringifyOr(patch.lootTable,) : existing.loot_table,
    territorial: patch.territorial !== undefined ? (patch.territorial ? 1 : 0) : existing.territorial,
    nocturnal: patch.nocturnal !== undefined ? (patch.nocturnal ? 1 : 0) : existing.nocturnal,
    pack_size: patch.packSize ?? existing.pack_size,
    behavior: patch.behavior !== undefined ? jsonStringifyOr(patch.behavior,) : existing.behavior,
    updated_at: now.toISOString(),
  };

  await db.updateTable("monster_templates",).set(values,).where("id", "=", templateId,).execute();
  return await db.selectFrom("monster_templates",).selectAll()
    .where("id", "=", templateId,).executeTakeFirstOrThrow();
}

/**
 * Delete a world-owned template. `monster_spawns.template_id` cascades on
 * delete via the shipped FK.
 * @returns true when a row was removed
 */
export async function deleteMonsterTemplate(
  options: DeleteMonsterTemplateOptions,
): Promise<boolean> {
  const { db, worldId, templateId, } = options;
  const result = await db
    .deleteFrom("monster_templates",)
    .where("id", "=", templateId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  return Number(result.numDeletedRows,) > 0;
}

/**
 * Converge the placed spawns for `(world_id, location_id, template_id)` to
 * `targetCount`: insert missing rows or delete the newest surplus rows.
 * Idempotent on repeat, and writes an audit row in the same transaction.
 * @returns null when the location or visible template does not exist
 */
export async function convergeSpawns(
  options: ConvergeSpawnsOptions,
): Promise<ConvergeSpawnsResult | null> {
  const { db, worldId, locationId, templateId, targetCount, now, userId, reason, action, } = options;
  return withTransaction(db, async (trx,) => {
    const location = await trx.selectFrom("locations",).select("id",)
      .where("id", "=", locationId,).where("world_id", "=", worldId,).executeTakeFirst();

    if (!location) { return null; }

    const template = await trx.selectFrom("monster_templates",).select("id",)
      .where("id", "=", templateId,)
      .where((eb,) => eb.or([eb("world_id", "is", null,), eb("world_id", "=", worldId,),],))
      .executeTakeFirst();

    if (!template) { return null; }

    const existing = await trx.selectFrom("monster_spawns",).select("id",)
      .where("world_id", "=", worldId,)
      .where("location_id", "=", locationId,)
      .where("template_id", "=", templateId,)
      .orderBy("spawned_at", "asc",).orderBy("id", "asc",)
      .execute();

    const before = existing.length;
    const at = now.toISOString();
    let inserted = 0;
    let deleted = 0;

    if (targetCount > before) {
      const rows = Array.from({ length: targetCount - before, }, () => ({
        id: uid(),
        world_id: worldId,
        location_id: locationId,
        template_id: templateId,
        spawned_at: at,
        territory_center_x: 0,
        territory_center_y: 0,
        territory_radius: 0,
        despawn_at: null,
      }),);

      await trx.insertInto("monster_spawns",).values(rows,).execute();
      inserted = rows.length;
    } else if (targetCount < before) {
      const surplus = existing.slice(targetCount,).map((row,) => row.id);
      await trx.deleteFrom("monster_spawns",).where("id", "in", surplus,).execute();
      deleted = surplus.length;
    }

    const meta = { locationId, worldId, before, after: targetCount, targetCount, reason, };
    await trx.insertInto("log_entries",).values({
      id: randomUUID(),
      level: 6,
      timestamp: Date.now(),
      time: at,
      message: `Bestiary ${action}: ${before} -> ${targetCount} spawns (${reason})`,
      module: "rpg-bestiary",
      action,
      event_type: "admin",
      entity_type: "monster_template",
      entity_id: templateId,
      user_id: userId,
      meta: jsonStringifyOr(meta,),
    },).execute();

    return { before, after: targetCount, inserted, deleted, };
  },);
}
