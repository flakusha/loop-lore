// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RPG opt-in flag helpers for the world create/update handlers.
 *
 * Worlds carry one master switch (`rpg_enabled`) plus one flag per mechanic
 * (`rpg_dice`, `rpg_checks`, `rpg_combat`, `rpg_xp`, `rpg_loot`, `rpg_quests`,
 * `rpg_skills`).
 * The chat-command gates in `src/rpg/service/world-gate.ts` enforce the
 * per-mechanic flags; these helpers keep the stored columns consistent with
 * what the API caller asked for.
 * @param value
 * @returns 1 or 0 for a recognized boolean, or null when the caller said nothing
 */
export function toRpgFlag(value: unknown,): 0 | 1 | null {
  if (value === true || value === 1) { return 1; }
  if (value === false || value === 0) { return 0; }
  return null;
}

/** Stored RPG columns for a `worlds` insert. */
export interface RpgCreateFlags {
  rpg_enabled: 0 | 1;
  rpg_dice: 0 | 1;
  rpg_checks: 0 | 1;
  rpg_combat: 0 | 1;
  rpg_xp: 0 | 1;
  rpg_loot: 0 | 1;
  rpg_economy: 0 | 1;
  rpg_trading: 0 | 1;
  rpg_theft: 0 | 1;
  rpg_quests: 0 | 1;
  rpg_skills: 0 | 1;
}

/**
 * Build the stored RPG columns for a new world.
 *
 * Creation parity: per-mechanic flags default to the world's own opt-in
 * value, so an RPG world starts fully armed and a plain world stays off.
 * Theft stays off by default unless explicitly opted in.
 * @param body - Raw request-body values (camelCase flag names).
 * @returns Snake_case columns ready to spread into the insert.
 */
export function rpgCreateFlags(body: Record<string, unknown>,): RpgCreateFlags {
  const rpgEnabled = toRpgFlag(body.rpgEnabled,) ?? 0;
  return {
    rpg_enabled: rpgEnabled,
    rpg_dice: toRpgFlag(body.rpgDice,) ?? rpgEnabled,
    rpg_checks: toRpgFlag(body.rpgChecks,) ?? rpgEnabled,
    rpg_combat: toRpgFlag(body.rpgCombat,) ?? rpgEnabled,
    rpg_xp: toRpgFlag(body.rpgXp,) ?? rpgEnabled,
    rpg_loot: toRpgFlag(body.rpgLoot,) ?? rpgEnabled,
    rpg_economy: toRpgFlag(body.rpgEconomy,) ?? rpgEnabled,
    rpg_trading: toRpgFlag(body.rpgTrading,) ?? rpgEnabled,
    // Theft is opt-in only; never auto-arm from master.
    rpg_theft: toRpgFlag(body.rpgTheft,) ?? 0,
    rpg_quests: toRpgFlag(body.rpgQuests,) ?? rpgEnabled,
    rpg_skills: toRpgFlag(body.rpgSkills,) ?? rpgEnabled,
  };
}

/**
 * Fold RPG opt-in flags from an update body into the update map.
 *
 * The master switch arms every mechanic; per-mechanic flags applied after it
 * refine the result, so one request can enable RPG and opt a mechanic back out.
 * @param body - Raw request-body values (camelCase flag names).
 * @param updates - Update map receiving snake_case columns.
 * @returns {void}
 */
export function applyRpgUpdates(body: Record<string, unknown>, updates: Record<string, unknown>,): void {
  const rpgEnabled = toRpgFlag(body.rpgEnabled,);
  if (rpgEnabled != null) {
    updates.rpg_enabled = rpgEnabled;
    updates.rpg_dice = rpgEnabled;
    updates.rpg_checks = rpgEnabled;
    updates.rpg_combat = rpgEnabled;
    updates.rpg_xp = rpgEnabled;
    updates.rpg_loot = rpgEnabled;
    updates.rpg_economy = rpgEnabled;
    updates.rpg_trading = rpgEnabled;
    // Theft is opt-in only; master toggle never arms it.
    if (rpgEnabled === 0) { updates.rpg_theft = 0; }
    updates.rpg_quests = rpgEnabled;
    updates.rpg_skills = rpgEnabled;
  }

  const dice = toRpgFlag(body.rpgDice,);
  if (dice != null) { updates.rpg_dice = dice; }
  const checks = toRpgFlag(body.rpgChecks,);
  if (checks != null) { updates.rpg_checks = checks; }
  const combat = toRpgFlag(body.rpgCombat,);
  if (combat != null) { updates.rpg_combat = combat; }
  const xp = toRpgFlag(body.rpgXp,);
  if (xp != null) { updates.rpg_xp = xp; }
  const loot = toRpgFlag(body.rpgLoot,);
  if (loot != null) { updates.rpg_loot = loot; }
  const economy = toRpgFlag(body.rpgEconomy,);
  if (economy != null) { updates.rpg_economy = economy; }
  const trading = toRpgFlag(body.rpgTrading,);
  if (trading != null) { updates.rpg_trading = trading; }
  const theft = toRpgFlag(body.rpgTheft,);
  if (theft != null) { updates.rpg_theft = theft; }
  const quests = toRpgFlag(body.rpgQuests,);
  if (quests != null) { updates.rpg_quests = quests; }
  const skills = toRpgFlag(body.rpgSkills,);
  if (skills != null) { updates.rpg_skills = skills; }
  // Master = OR(mechanics) parity (rpgMasterMechanics in world-gate.ts):
  // a bare per-mechanic opt-in on a world whose master was not addressed
  // arms the master so stored state never drifts to off:on. An explicit
  // rpgEnabled in the body always wins.
  const anyMechanicOn = [dice, checks, combat, xp, loot, economy, trading, theft, quests, skills,].some((v,) =>
    v === 1
  );
  if (rpgEnabled == null && anyMechanicOn) { updates.rpg_enabled = 1; }
}
