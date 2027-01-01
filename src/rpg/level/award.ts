// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Award internals for the LevelService (FEAT-levelservice).
 *
 * Split from `service.ts` so the orchestrator stays under the 250-line
 * ceiling. Everything here runs INSIDE the caller's transaction: the grant
 * applies sheet benefits and appends the ledger row, the replay path
 * reconciles a sheet that is stale relative to an already-recorded ledger
 * row (crash between the two writes, or a lost sheet).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema.js";
import { createCharacterStats, updateCharacterStats, } from "../service/character-stats.js";
import { logXp, } from "../service/xp.js";
import { abilityModifier, } from "../stats/modifiers.js";
import { awardXp, xpToNextLevel, } from "../xp/calculation.js";
import { grantsAsi, hpOnLevelUp, } from "../xp/levelup.js";
import { autoResolveIfAutonomous, stageLevelUpDecision, } from "./decisions.js";
import { applyOrganicGrowth, } from "./growth.js";
import { auditLevelUp, } from "./level-audit.js";
import { parseHitDie, toResult, } from "./result.js";
import {
  type AwardXpInput,
  type AwardXpResult,
  ENSURED_STATS_DEFAULTS,
  LevelServiceError,
  XP_TO_NEXT_MAX_SENTINEL,
} from "./types.js";

/** Raw `character_stats` row as the pipeline needs it. */
export interface StatsRow {
  id: string;
  actor_id: string;
  level: number;
  hp: number;
  max_hp: number;
  str: number;
  dex: number;
  con: number;
  int: number;
  wis: number;
  cha: number;
  hit_dice: string;
  xp: number;
  xp_to_next: number;
  pending_asi: number;
}

/** The ledger fields the replay/reconcile path needs. */
export type LedgerGrant = Pick<AwardXpInput, "actorId" | "source" | "referenceId" | "description" | "chatId"> & {
  /** Validated, clamped amount. */
  amount: number;
};

/**
 * Read the actor's stats row, creating a baseline row when none exists.
 *
 * "Read/ensure" contract from the LevelService ticket: every XP source can
 * assume a row after this call, so first-time awarders (a battle NPC's first
 * fight, a fresh discovery actor) never need their own bootstrap path.
 * @param db
 * @param actorId
 * @returns The actor's (possibly just-created) stats row.
 * @throws {LevelServiceError} `stats_unavailable` when the ensured row still
 *   cannot be read back.
 */
export async function ensureCharacterStats(
  db: Kysely<DB>,
  actorId: string,
): Promise<StatsRow> {
  const existing = await readStats(db, actorId,);
  if (existing) { return existing; }

  // A concurrent first-ever ensure wins the new uq_character_stats_actor
  // key instead — re-read their row (same lost-race shape as getPair).
  try {
    await createCharacterStats({ database: db, }, {
      actorId,
      hp: ENSURED_STATS_DEFAULTS.hp,
      maxHp: ENSURED_STATS_DEFAULTS.maxHp,
      ac: ENSURED_STATS_DEFAULTS.ac,
    },);
  } catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    const message = cause instanceof Error ? cause.message : String(cause ?? "",);
    const lostRace = code === "SQLITE_CONSTRAINT_UNIQUE" || /UNIQUE constraint failed/.test(message,);
    if (!lostRace) { throw cause; }
  }

  const created = await readStats(db, actorId,);
  if (!created) {
    throw new LevelServiceError(
      `character_stats row for actor ${actorId} could not be ensured`,
      "stats_unavailable",
    );
  }

  return created;
}

/**
 * Compare-and-swap attempts for one sheet write. Contention is
 * microtask-brief (the loser just re-reads and recomputes), so a small
 * fixed bound suffices.
 */
// ponytail: fixed bound, not backoff — CAS losers recompute from a fresh row in microseconds
const MAX_SHEET_CAS_ATTEMPTS = 10;

/**
 * Pure sheet math for one grant: XP/level thresholds, level-up HP and the
 * ASI budget. No writes — safe to re-run on a fresher row after a CAS miss.
 * @param stats Sheet row the math runs against.
 * @param grant
 */
export function computeSheetUpdate(stats: StatsRow, grant: LedgerGrant,): {
  newLevel: number;
  newXp: number;
  persistedXpToNext: number;
  hpGained: number;
  asiGranted: number;
} {
  const applied = awardXp(stats.level, stats.xp, grant.amount,);
  // Never decrease a persisted level, even if the stored level/xp pair was
  // inconsistent with the threshold table (defensive; the math is xp-driven).
  const newLevel = Math.max(stats.level, applied.newLevel,);

  const hitDie = parseHitDie(stats.hit_dice,);
  const conMod = abilityModifier(stats.con,);

  let hpGained = 0;
  let asiGranted = 0;
  for (let level = stats.level + 1; level <= newLevel; level++) {
    hpGained += hpOnLevelUp(hitDie, conMod,);
    if (grantsAsi(level,)) { asiGranted += 1; }
  }

  const nextXpToNext = xpToNextLevel(newLevel, applied.newXp,);

  return {
    newLevel,
    newXp: applied.newXp,
    persistedXpToNext: Number.isFinite(nextXpToNext,)
      ? nextXpToNext
      : XP_TO_NEXT_MAX_SENTINEL,
    hpGained,
    asiGranted,
  };
}

/**
 * Re-apply a recorded grant to a stale sheet and return the outcome parts.
 * Shared by the apply and replay paths so the benefit math (HP, ASI, drift,
 * decision staging) can never drift apart.
 * @param db Transaction-scoped handle.
 * @param stats Current sheet row (already ensured).
 * @param grant
 * @returns the HP and ASI gained, plus the sheet as it stands after the write
 */
export async function applySheetBenefits(
  db: Kysely<DB>,
  stats: StatsRow,
  grant: LedgerGrant,
): Promise<{ hpGained: number; asiGranted: number; previousLevel: number; stats: StatsRow }> {
  for (let attempt = 1; attempt <= MAX_SHEET_CAS_ATTEMPTS; attempt++) {
    const base = attempt === 1 ? stats : await ensureCharacterStats(db, grant.actorId,);
    const computed = computeSheetUpdate(base, grant,);

    const written = await updateCharacterStats({ database: db, }, base.id, {
      level: computed.newLevel,
      xp: computed.newXp,
      xpToNext: computed.persistedXpToNext,
      maxHp: base.max_hp + computed.hpGained,
      hp: Math.min(base.hp + computed.hpGained, base.max_hp + computed.hpGained,),
      pendingAsi: base.pending_asi + computed.asiGranted,
    }, {
      xp: base.xp,
      level: base.level,
      hp: base.hp,
      maxHp: base.max_hp,
      pendingAsi: base.pending_asi,
      xpToNext: base.xp_to_next,
    },);

    if (!written) {
      continue;
    }

    // Organic drift: one activity-weighted ability point per level gained,
    // applied after the HP bookkeeping (the roll above used the pre-drift
    // CON modifier — drift never retroactively re-rolls earlier levels).
    for (let i = 0; i < computed.newLevel - base.level; i++) {
      await applyOrganicGrowth(db, grant.actorId,);
    }

    // Stage the level-up decision surface for the ASI budget: a chat question
    // when the award carries a chat, and an immediate affinity spend for
    // autonomous actors so a threshold never blocks an LLM turn.
    if (computed.asiGranted > 0) {
      await stageLevelUpDecision(db, grant.actorId, grant.chatId,);
      await autoResolveIfAutonomous(db, grant.actorId,);
    }

    // Level-up audit: one growth_log row per level gained. Best-effort —
    // the audit helper swallows static-mode refusals and other failures so
    // the award never throws for a logging write.
    await auditLevelUp(db, grant.actorId, base.level, computed.newLevel,);

    const after = await readStats(db, grant.actorId,);
    return {
      hpGained: computed.hpGained,
      asiGranted: computed.asiGranted,
      // The winning base, not the entry snapshot: a CAS retry recomputes
      // from a fresher row, so the entry level would mislabel the ascent.
      previousLevel: base.level,
      stats: after ?? { ...base, level: computed.newLevel, xp: computed.newXp, },
    };
  }

  throw new LevelServiceError(
    `character_stats for actor ${grant.actorId} changed under a concurrent award`,
    "concurrent_update",
  );
}

/**
 * Apply the full grant: sheet benefits (level/xp/HP/ASI), organic drift and
 * decision staging, then the ledger row. Caller owns the transaction.
 * @param db Transaction-scoped handle.
 * @param grant
 * @returns the sheet after the grant with the ledger entry that recorded it
 */
export async function applyGrant(db: Kysely<DB>, grant: LedgerGrant,): Promise<AwardXpResult> {
  const before = await ensureCharacterStats(db, grant.actorId,);
  const { hpGained, asiGranted, previousLevel, stats, } = await applySheetBenefits(db, before, grant,);

  const ledgerId = await logXp({ database: db, }, {
    actorId: grant.actorId,
    amount: grant.amount,
    source: grant.source,
    description: grant.description,
    referenceId: grant.referenceId,
    chatId: grant.chatId,
  },);

  return toResult({
    ledgerId,
    actorId: grant.actorId,
    stats,
    previousLevel,
    hpGained,
    asiGranted,
    deduped: false,
  },);
}

export async function readStats(db: Kysely<DB>, actorId: string,): Promise<StatsRow | null> {
  const row = await db
    .selectFrom("character_stats",)
    .where("actor_id", "=", actorId,)
    .select([
      "id",
      "actor_id",
      "level",
      "hp",
      "max_hp",
      "str",
      "dex",
      "con",
      "int",
      "wis",
      "cha",
      "hit_dice",
      "xp",
      "xp_to_next",
      "pending_asi",
    ],)
    .executeTakeFirst();

  return row ?? null;
}
