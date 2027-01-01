// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-reward application. Only `story_points` is wired today; the route
 * boundary rejects the unwired reward types, and legacy rows containing them
 * remain no-ops pending dedicated services.
 *
 * @module rpg/achievements/service/reward-apply
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db";
import { earnStoryPoints, } from "../../../services/agency/story-points";
import { getLog, } from "./helpers";
import type { AchievementReward, } from "./types";

/** Context passed to a per-reward applicator. */
export interface RewardApplyCtx {
  db: Kysely<DB>;
  playerId: string;
  achievementId: string;
}

type TransactionLike = { isTransaction?: boolean };

/**
 * `earnStoryPoints` unconditionally opens its own transaction, but Kysely
 * throws when `transaction()` is called on an active transaction. Flatten
 * that inner transaction onto the outer one so claim + payout stay atomic.
 * @param db active transaction or root database handle
 * @returns transaction-compatible handle for `earnStoryPoints`
 */
function transactionAwareDb(db: Kysely<DB>,): Kysely<DB> {
  if ((db as unknown as TransactionLike).isTransaction !== true) { return db; }

  return new Proxy(db, {
    get(target, prop,) {
      if (prop === "transaction") {
        return () => ({
          execute: async <T,>(fn: (trx: Kysely<DB>,) => Promise<T>,): Promise<T> => await fn(target,),
        });
      }

      const value = Reflect.get(target, prop, target,);
      return typeof value === "function" ? value.bind(target,) : value;
    },
  },);
}

/**
 * Apply a single achievement reward. Returns `true` when the reward was
 * dispatched (whether it ultimately succeeded or was logged as a failure).
 * Legacy non-`story_points` reward types remain no-ops; callers should not
 * assume success for them.
 * @param {AchievementReward} reward
 * @param {RewardApplyCtx} ctx
 * @returns {Promise<boolean>}
 */
export async function applySingleAchievementReward(
  reward: AchievementReward,
  ctx: RewardApplyCtx,
): Promise<boolean> {
  if (reward.type !== "story_points") { return false; }
  const amount = Number(reward.value,);
  if (!Number.isFinite(amount,) || amount <= 0) { return false; }
  try {
    await earnStoryPoints(transactionAwareDb(ctx.db,), {
      actorId: ctx.playerId,
      worldId: null,
      amount: Math.floor(amount,),
      reason: `achievement:${ctx.achievementId}`,
    },);

    return true;
  } catch (err) {
    getLog().warn("story_points reward application failed", {
      playerId: ctx.playerId,
      achievementId: ctx.achievementId,
      amount,
      err: err instanceof Error ? err.message : String(err,),
    },);

    return false;
  }
}
