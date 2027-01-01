// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db";
import { withTransaction, } from "../../../db/transaction";
import { insertUnique, } from "../../../db/upsert-helpers";
import { safeJsonStringify, } from "../../../utils";
import { getAchievement, listAchievements, } from "./crud";
import { getLog, rowToPlayerAchievement, } from "./helpers";
import { applySingleAchievementReward, } from "./reward-apply";
import type {
  AchievementReward,
  PlayerAchievement,
  ProgressUpdateResult,
} from "./types";

/**
 * Get player achievement progress.
 * @param db
 * @param playerId
 * @param achievementId
 * @returns the player's progress row, or null when they have no entry for it
 */
export async function getPlayerAchievement(
  db: Kysely<DB>,
  playerId: string,
  achievementId: string,
): Promise<PlayerAchievement | null> {
  const row = await (db as any)
    .selectFrom("player_achievements",)
    .where("player_id", "=", playerId,)
    .where("achievement_id", "=", achievementId,)
    .selectAll()
    .executeTakeFirst();

  return row ? rowToPlayerAchievement(row,) : null;
}

/**
 * Get all achievements for a player.
 * @param db
 * @param playerId
 * @returns every progress row belonging to the player
 */
export async function getPlayerAchievements(db: Kysely<DB>, playerId: string,): Promise<PlayerAchievement[]> {
  const rows = await (db as any)
    .selectFrom("player_achievements",)
    .where("player_id", "=", playerId,)
    .orderBy("unlocked_at", "desc",)
    .selectAll()
    .execute();

  return Array.from(rows, (row: any,) => rowToPlayerAchievement(row,),);
}

/**
 * Update achievement progress for a player.
 * @param db
 * @param playerId
 * @param achievementId
 * @param progressIncrement
 * @throws {Error} When the achievement does not exist or the CAS claim stays contended.
 * @returns the new progress total and whether this call unlocked the achievement
 */
export async function updateProgress(
  db: Kysely<DB>,
  playerId: string,
  achievementId: string,
  progressIncrement = 1,
): Promise<ProgressUpdateResult> {
  const achievement = await getAchievement(db, achievementId,);
  if (!achievement) { throw new Error("Achievement not found",); }

  // Encode the pair into the existing `id` primary key: no migration can add
  // UNIQUE(player_id, achievement_id), but the PK still serializes claim of
  // the row for new writes across connections.
  const encodedId = safeJsonStringify([playerId, achievementId,],);
  if (!encodedId.ok) { throw new Error("Failed to encode achievement key",); }
  const id = encodedId.value;
  const maxProgress = achievement.unlockCondition.count ?? 1;
  const now = new Date().toISOString();

  return withTransaction(db, async (trx,) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      let row = await getPlayerAchievement(trx, playerId, achievementId,);
      if (!row) {
        const claimed = await insertUnique(trx, "player_achievements", {
          id,
          player_id: playerId,
          achievement_id: achievementId,
          progress: 0,
          max_progress: maxProgress,
          status: "locked",
          unlocked_at: null,
          claimed_at: null,
          metadata: "{}",
          created_at: now,
          updated_at: now,
        }, ["id",],);

        if (claimed === "skipped") { continue; }
        row = {
          id,
          playerId,
          achievementId,
          progress: 0,
          maxProgress,
          status: "locked",
          isUnlocked: false,
          unlockedAt: null,
          claimedAt: null,
          metadata: {},
          createdAt: now,
          updatedAt: now,
        };
      }

      if (row.isUnlocked) {
        return {
          achievementId,
          playerId,
          oldProgress: row.progress,
          newProgress: row.progress,
          unlocked: false,
          rewards: [],
        };
      }

      const oldProgress = row.progress;
      const newProgress = Math.max(0, Math.min(oldProgress + progressIncrement, row.maxProgress,),);
      const unlocked = newProgress >= row.maxProgress;

      const updated = await trx
        .updateTable("player_achievements",)
        .set({
          progress: newProgress,
          status: unlocked ? "unlocked" : "locked",
          unlocked_at: unlocked ? now : null,
          updated_at: now,
        },)
        .where("id", "=", row.id,)
        .where("progress", "=", row.progress,)
        .where("status", "=", "locked",)
        .executeTakeFirst();

      if (Number(updated?.numUpdatedRows ?? 0n,) !== 1) { continue; }

      if (unlocked) {
        getLog().info("Achievement unlocked", {
          playerId,
          achievementId,
          name: achievement.name,
        },);
      }

      return {
        achievementId,
        playerId,
        oldProgress,
        newProgress,
        unlocked,
        rewards: unlocked ? achievement.rewards : [],
      };
    }

    throw new Error("Achievement progress conflict",);
  },);
}

/**
 * Claim achievement rewards. Claim + payout are one atomic unit, so a
 * concurrent second claim touches 0 rows and throws rather than double-credit.
 * @param db
 * @param playerId
 * @param achievementId
 * @throws {Error} On missing/locked player achievement, prior claim, or missing achievement.
 * @returns the rewards credited by this claim
 */
export async function claimRewards(
  db: Kysely<DB>,
  playerId: string,
  achievementId: string,
): Promise<AchievementReward[]> {
  const playerAchievement = await getPlayerAchievement(db, playerId, achievementId,);
  if (!playerAchievement) { throw new Error("Player achievement not found",); }
  if (!playerAchievement.isUnlocked) { throw new Error("Achievement not unlocked",); }
  if (playerAchievement.claimedAt) { throw new Error("Rewards already claimed",); }

  const achievement = await getAchievement(db, achievementId,);
  if (!achievement) { throw new Error("Achievement not found",); }

  const now = new Date().toISOString();

  // BUG-achievement-claimrewards-double-credit-race-and-lost-reward-:
  // claim + payout must be one atomic unit. The UPDATE is conditional on
  // `claimed_at IS NULL` so a concurrent second claim touches 0 rows and
  // throws instead of double-crediting; the payout runs inside the same
  // transaction so a crash cannot strand a claimed-but-unpaid row.
  await withTransaction(db, async (trx,) => {
    const claimUpdate = await trx
      .updateTable("player_achievements",)
      .set({
        status: "claimed",
        claimed_at: now,
        updated_at: now,
      },)
      .where("id", "=", playerAchievement.id,)
      .where("player_id", "=", playerId,)
      .where("achievement_id", "=", achievementId,)
      .where("claimed_at", "is", null,)
      .execute();

    // Bun's sqlite dialect reports `numUpdatedRows` on UpdateResult.
    const affected = Number(
      (claimUpdate[0] as unknown as Record<string, unknown> | undefined)?.numUpdatedRows ?? 0n,
    );

    if (affected !== 1) {
      throw new Error("Rewards already claimed",);
    }

    // Apply rewards — see `./reward-apply` for the per-type applicator.
    for (const reward of achievement.rewards) {
      const applied = await applySingleAchievementReward(
        reward,
        { db: trx, playerId, achievementId, },
      );

      if (reward.type === "story_points" && !applied) {
        throw new Error(`Failed to apply achievement reward: ${reward.type}`,);
      }
    }
  },);

  getLog().info("Achievement rewards claimed", {
    playerId,
    achievementId,
    name: achievement.name,
  },);

  return achievement.rewards;
}

/**
 * Check if achievement is unlocked for player.
 * @param db
 * @param playerId
 * @param achievementId
 * @returns true once the player has unlocked this achievement
 */
export async function isUnlocked(db: Kysely<DB>, playerId: string, achievementId: string,): Promise<boolean> {
  const playerAchievement = await getPlayerAchievement(db, playerId, achievementId,);
  return playerAchievement?.isUnlocked ?? false;
}

/**
 * Get achievement statistics (unlock totals, per-category and per-tier) for a player.
 * @param db
 * @param playerId
 * @returns unlocked/total counts plus per-category and per-tier unlock breakdowns
 */
export async function getPlayerStats(db: Kysely<DB>, playerId: string,): Promise<{
  totalUnlocked: number;
  totalAvailable: number;
  byCategory: Record<string, number>;
  byTier: Record<string, number>;
}> {
  const playerAchievements = await getPlayerAchievements(db, playerId,);
  const allAchievements = await listAchievements(db, undefined, true,);

  const unlocked: typeof playerAchievements = [];
  for (const pa of playerAchievements) {
    if (pa.isUnlocked) { unlocked.push(pa,); }
  }

  const byCategory: Record<string, number> = {};
  const byTier: Record<string, number> = {};

  for (const pa of unlocked) {
    const achievement = allAchievements.find((a,) => a.id === pa.achievementId);
    if (achievement) {
      byCategory[achievement.category] = (byCategory[achievement.category] ?? 0) + 1;
      byTier[achievement.tier] = (byTier[achievement.tier] ?? 0) + 1;
    }
  }

  return {
    totalUnlocked: unlocked.length,
    totalAvailable: allAchievements.length,
    byCategory,
    byTier,
  };
}
