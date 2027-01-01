// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { CharacterState, } from "../../db/enums-core";
import { log, } from "./log.js";
import type { RpgServiceDeps, } from "./types.js";
/** */
export interface CreateCharacterStatsParams {
  actorId: string;
  level?: number;
  hp: number;
  maxHp: number;
  mp?: number;
  maxMp?: number;
  ac: number;
  speed?: number;
  str?: number;
  dex?: number;
  con?: number;
  int?: number;
  wis?: number;
  cha?: number;
  /** Cognition: NPC behavior profile */
  behaviorProfile?: string;
  /** Cognition: likelihood to withhold info (0–1) */
  evasiveness?: number;
  /** Cognition: likelihood to assist (0–1) */
  cooperativeness?: number;
  /** Cognition: combat initiation threshold (0–1) */
  aggressionThreshold?: number;
}

/**
 * @param deps
 * @param params
 * @returns {Promise<string>}
 */
export async function createCharacterStats(
  deps: RpgServiceDeps,
  params: CreateCharacterStatsParams,
): Promise<string> {
  const { database, } = deps;
  const id = crypto.randomUUID();

  await database
    .insertInto("character_stats",)
    .values({
      id,
      actor_id: params.actorId,
      level: params.level ?? 1,
      hp: params.hp,
      max_hp: params.maxHp,
      temp_hp: 0,
      mp: params.mp ?? 0,
      max_mp: params.maxMp ?? 0,
      ac: params.ac,
      speed: params.speed ?? 30,
      str: params.str ?? 10,
      dex: params.dex ?? 10,
      con: params.con ?? 10,
      int: params.int ?? 10,
      wis: params.wis ?? 10,
      cha: params.cha ?? 10,
      hit_dice: "{}",
      death_save_successes: 0,
      death_save_failures: 0,
      xp: 0,
      xp_to_next: 0,
      behavior_profile: params.behaviorProfile ?? null,
      evasiveness: params.evasiveness ?? null,
      cooperativeness: params.cooperativeness ?? null,
      aggression_threshold: params.aggressionThreshold ?? null,
      character_state: "active",
      conditions: "[]",
      active_effects: "[]",
    },)
    .execute();

  log().debug("Created character stats", { id, actorId: params.actorId, },);
  return id;
}

/**
 * @param deps
 * @param actorId
 * @returns {Promise<{ id: string; level: number; hp: number; maxHp: number; tempHp: number; mp: number; maxMp: number; ac: number; speed: number; str: number; dex: number; con: number; int: number; wis: number; cha: number; ... 8 more ...; activeEffects: string; } | null>}
 */
export async function getCharacterStats(
  deps: RpgServiceDeps,
  actorId: string,
): Promise<
  {
    id: string;
    level: number;
    hp: number;
    maxHp: number;
    tempHp: number;
    mp: number;
    maxMp: number;
    ac: number;
    speed: number;
    str: number;
    dex: number;
    con: number;
    int: number;
    wis: number;
    cha: number;
    xp: number;
    xpToNext: number;
    behaviorProfile: string | null;
    evasiveness: number | null;
    cooperativeness: number | null;
    aggressionThreshold: number | null;
    characterState: CharacterState;
    conditions: string;
    activeEffects: string;
    pendingAsi: number;
  } | null
> {
  const { database, } = deps;

  const row = await database
    .selectFrom("character_stats",)
    .where("actor_id", "=", actorId,)
    .selectAll()
    .executeTakeFirst();

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    level: row.level,
    hp: row.hp,
    maxHp: row.max_hp,
    tempHp: row.temp_hp,
    mp: row.mp,
    maxMp: row.max_mp,
    ac: row.ac,
    speed: row.speed,
    str: row.str,
    dex: row.dex,
    con: row.con,
    int: row.int,
    wis: row.wis,
    cha: row.cha,
    xp: row.xp,
    xpToNext: row.xp_to_next,
    behaviorProfile: row.behavior_profile,
    evasiveness: row.evasiveness,
    cooperativeness: row.cooperativeness,
    aggressionThreshold: row.aggression_threshold,
    characterState: row.character_state,
    conditions: row.conditions,
    activeEffects: row.active_effects,
    pendingAsi: row.pending_asi,
  };
}

/** */
export interface UpdateCharacterStatsParams {
  hp?: number;
  maxHp?: number;
  tempHp?: number;
  mp?: number;
  maxMp?: number;
  ac?: number;
  speed?: number;
  str?: number;
  dex?: number;
  con?: number;
  int?: number;
  wis?: number;
  cha?: number;
  level?: number;
  xp?: number;
  xpToNext?: number;
  behaviorProfile?: string;
  evasiveness?: number;
  cooperativeness?: number;
  aggressionThreshold?: number;
  characterState?: CharacterState;
  conditions?: string;
  activeEffects?: string;
  /** Allocatable ASI/level points staged but not yet spent. */
  pendingAsi?: number;
}

/**
 * @param deps
 * @param statsId
 * @param params
 * @param expected - optional version the write runs against; when present
 *   the row only updates while every listed column still matches
 *   (compare-and-swap). Award callers pass every column they compute from
 *   the base row so a concurrent HP/ASI write forces a retry instead of a
 *   silent overwrite; writers that skip `expected` stay last-writer-wins.
 * @returns {Promise<boolean>}
 */
export async function updateCharacterStats(
  deps: RpgServiceDeps,
  statsId: string,
  params: UpdateCharacterStatsParams,
  expected?: { xp: number; level: number; hp?: number; maxHp?: number; pendingAsi?: number; xpToNext?: number },
): Promise<boolean> {
  const { database, } = deps;

  const updates: Record<string, unknown> = {};
  if (params.hp !== undefined) { updates.hp = params.hp; }
  if (params.maxHp !== undefined) { updates.max_hp = params.maxHp; }
  if (params.tempHp !== undefined) { updates.temp_hp = params.tempHp; }
  if (params.mp !== undefined) { updates.mp = params.mp; }
  if (params.maxMp !== undefined) { updates.max_mp = params.maxMp; }
  if (params.ac !== undefined) { updates.ac = params.ac; }
  if (params.speed !== undefined) { updates.speed = params.speed; }
  if (params.str !== undefined) { updates.str = params.str; }
  if (params.dex !== undefined) { updates.dex = params.dex; }
  if (params.con !== undefined) { updates.con = params.con; }
  if (params.int !== undefined) { updates.int = params.int; }
  if (params.wis !== undefined) { updates.wis = params.wis; }
  if (params.cha !== undefined) { updates.cha = params.cha; }
  if (params.level !== undefined) { updates.level = params.level; }
  if (params.xp !== undefined) { updates.xp = params.xp; }
  if (params.xpToNext !== undefined) { updates.xp_to_next = params.xpToNext; }
  if (params.behaviorProfile !== undefined) { updates.behavior_profile = params.behaviorProfile; }
  if (params.evasiveness !== undefined) { updates.evasiveness = params.evasiveness; }
  if (params.cooperativeness !== undefined) { updates.cooperativeness = params.cooperativeness; }
  if (params.aggressionThreshold !== undefined) { updates.aggression_threshold = params.aggressionThreshold; }
  if (params.characterState !== undefined) { updates.character_state = params.characterState; }
  if (params.conditions !== undefined) { updates.conditions = params.conditions; }
  if (params.activeEffects !== undefined) { updates.active_effects = params.activeEffects; }
  if (params.pendingAsi !== undefined) { updates.pending_asi = params.pendingAsi; }

  if (Object.keys(updates,).length === 0) {
    return false;
  }

  updates.updated_at = new Date().toISOString();

  let sheetUpdate = database
    .updateTable("character_stats",)
    .set(updates,)
    .where("id", "=", statsId,);

  if (expected !== undefined) {
    sheetUpdate = sheetUpdate
      .where("xp", "=", expected.xp,)
      .where("level", "=", expected.level,);

    if (expected.hp !== undefined) { sheetUpdate = sheetUpdate.where("hp", "=", expected.hp,); }
    if (expected.maxHp !== undefined) { sheetUpdate = sheetUpdate.where("max_hp", "=", expected.maxHp,); }
    if (expected.pendingAsi !== undefined) {
      sheetUpdate = sheetUpdate.where("pending_asi", "=", expected.pendingAsi,);
    }

    if (expected.xpToNext !== undefined) {
      sheetUpdate = sheetUpdate.where("xp_to_next", "=", expected.xpToNext,);
    }
  }

  const result = await sheetUpdate.executeTakeFirst();

  const updated = Number(result.numUpdatedRows,) > 0;
  if (updated) {
    log().debug("Updated character stats", { statsId, },);
  }

  return updated;
}
