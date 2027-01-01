// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World-Gate — RPG mechanics opt-in per world.
 *
 * Worlds set `rpg_enabled = 1` to activate RPG features.
 * Routes that modify RPG state should call `requireRpgEnabled` when a
 * world context is available.
 */

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { CompositeValidator, createMachine, type StateDef, } from "../../db/state";

/** */
export interface WorldGateResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Check if a world has RPG mechanics enabled.
 * @param database
 * @param worldId
 * @returns `{ allowed: true }` or `{ allowed: false, reason }`.
 */
export async function checkRpgEnabled(
  database: Kysely<DB>,
  worldId: string,
): Promise<WorldGateResult> {
  const world = await database
    .selectFrom("worlds",)
    .select("rpg_enabled",)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  if (!world) {
    return { allowed: false, reason: "World not found", };
  }

  if (!world.rpg_enabled) {
    return { allowed: false, reason: "RPG mechanics are not enabled for this world", };
  }

  return { allowed: true, };
}

/**
 * Per-mechanic RPG opt-in flags for one world.
 *
 * Backed by the `rpg_*` integer columns on `worlds` (migration
 * `004_world_mechanics`, backfilled from `rpg_enabled` for parity).
 * Integer 0/1 maps to boolean here; the database stays the source of
 * truth for persistence.
 */
export interface MechanicsConfig {
  dice: boolean;
  checks: boolean;
  combat: boolean;
  xp: boolean;
  loot: boolean;
  economy: boolean;
  trading: boolean;
  theft: boolean;
  quests: boolean;
  skills: boolean;
}

/** Mechanics selectable via `checkMechanicEnabled` (fixed set). */
export const RpgMechanic = {
  Dice: "dice",
  Checks: "checks",
  Combat: "combat",
  Xp: "xp",
  Loot: "loot",
  Economy: "economy",
  Trading: "trading",
  Theft: "theft",
  Quests: "quests",
  Skills: "skills",
} as const;

/** One RPG mechanic by name (see `RpgMechanic`). */
export type RpgMechanic = (typeof RpgMechanic)[keyof typeof RpgMechanic];

// ── Master × mechanic composite (004 parity invariant) ────
/** Flag axis value shared by the master and per-mechanic columns. */
export const RpgFlagState = {
  Off: "off",
  On: "on",
} as const;
/** */
export type RpgFlagState = (typeof RpgFlagState)[keyof typeof RpgFlagState];

const rpgFlagAxisDef: StateDef<RpgFlagState> = {
  values: ["off", "on",] as const,
  initial: "off",
  transitions: {
    off: ["on",],
    on: ["off",],
  },
  terminal: [],
};

/**
 * `rpg_enabled` × one mechanic flag. Write paths
 * (`routes/worlds/world-rpg-flags.ts`) keep master = OR(mechanics); reads
 * assert the pair so a drifted `off:on` row (mechanic armed while the
 * world has RPG off) fails loud instead of gating on an orphaned flag.
 */
export const rpgMasterMechanics = new CompositeValidator(
  createMachine(rpgFlagAxisDef,),
  createMachine(rpgFlagAxisDef,),
  ["off:off", "on:on", "on:off",] as const,
);

/**
 * Read the per-mechanic RPG flags for a world.
 * @param database
 * @param worldId
 * @returns Mechanics flags, or `null` when the world does not exist.
 */
export async function getMechanicsConfig(
  database: Kysely<DB>,
  worldId: string,
): Promise<MechanicsConfig | null> {
  const world = await database
    .selectFrom("worlds",)
    .select([
      "rpg_enabled",
      "rpg_dice",
      "rpg_checks",
      "rpg_combat",
      "rpg_xp",
      "rpg_loot",
      "rpg_economy",
      "rpg_trading",
      "rpg_theft",
      "rpg_quests",
      "rpg_skills",
    ],)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  if (!world) { return null; }
  const config: MechanicsConfig = {
    dice: Boolean(world.rpg_dice,),
    checks: Boolean(world.rpg_checks,),
    combat: Boolean(world.rpg_combat,),
    xp: Boolean(world.rpg_xp,),
    loot: Boolean(world.rpg_loot,),
    economy: Boolean(world.rpg_economy,),
    trading: Boolean(world.rpg_trading,),
    theft: Boolean(world.rpg_theft,),
    quests: Boolean(world.rpg_quests,),
    skills: Boolean(world.rpg_skills,),
  };

  // Master = OR(mechanics): a mechanic armed while `rpg_enabled` is off
  // is drift; fail loud instead of silently gating on it.
  const master = world.rpg_enabled ? RpgFlagState.On : RpgFlagState.Off;
  for (const mechanic of Object.keys(config,) as RpgMechanic[]) {
    rpgMasterMechanics.assertValid(master, config[mechanic] ? RpgFlagState.On : RpgFlagState.Off,);
  }

  return config;
}

/**
 * Check if one RPG mechanic is enabled for a world.
 * @param database
 * @param worldId
 * @param mechanic - Mechanic under test (see `RpgMechanic`).
 * @returns `{ allowed: true }` or `{ allowed: false, reason }`.
 */
export async function checkMechanicEnabled(
  database: Kysely<DB>,
  worldId: string,
  mechanic: RpgMechanic,
): Promise<WorldGateResult> {
  const config = await getMechanicsConfig(database, worldId,);
  if (!config) {
    return { allowed: false, reason: "World not found", };
  }

  if (!config[mechanic]) {
    return { allowed: false, reason: `RPG ${mechanic} mechanics are not enabled for this world`, };
  }

  return { allowed: true, };
}

/**
 * Gate a chat command on one RPG mechanic.
 *
 * Fail-open when there is no world context: commands invoked without a
 * database handle or outside a world chat keep their historical behavior
 * (parity with the pre-gate code, which knew no world). When a world is
 * known and the mechanic is off, returns the clean denial reply the
 * handler should send with `handled: true` — the mechanic never runs
 * and no game state is written.
 *
 * D1-A: manual-only battle triggers — combat starts solely via explicit
 * `/battle start` / `/attack`; no classifier auto-starts a battle.
 * TODO(D1-C): classification-based battle start with world/chat ruleset
 * applied (story intent → opt-in-gated auto-trigger).
 *
 * D2-A: the denial reply IS the guard — no failed-trigger bookkeeping.
 * TODO(D2-B): correct handling of world/character/NPC interactions on
 * denied or abandoned triggers (standings, reputation, cleanup).
 *
 * @param database - Kysely handle, or undefined when the caller has none.
 * @param worldId - Resolved world id, or undefined outside a world chat.
 * @param mechanic - Mechanic under test (see `RpgMechanic`).
 * @returns Denial reply, or `null` when the command may run.
 */
export async function checkCommandMechanic(
  database: Kysely<DB> | undefined,
  worldId: string | undefined,
  mechanic: RpgMechanic,
): Promise<string | null> {
  if (!database || !worldId) { return null; }
  const gate = await checkMechanicEnabled(database, worldId, mechanic,);
  if (gate.allowed) { return null; }
  return `**RPG not enabled:** ${gate.reason ?? "this mechanic is disabled"}.`;
}
