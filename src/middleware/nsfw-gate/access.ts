// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW access checks — user age/config gating and chat/actor rating checks.
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db";
import type { ContentRating, } from "../../db/enums";
import { effectiveNsfwConfig, } from "../../nsfw/runtime-config";
import { evaluateNsfwBase, loadGateInputs, } from "./base-eval";
import { NSFW_INTIMACY_THRESHOLD, } from "./constants";

/**
 * Check if a user is allowed to access NSFW content.
 *
 * Combines:
 * - NSFW config (allowNsfw toggle)
 * - User age (from birth_date + ageGate.minimumAge)
 * - Age gate acceptance
 * @param database
 * @param config
 * @param userId
 * @returns {Promise<{ allowed: boolean; reason?: string | undefined; }>}
 */
export async function canAccessNsfw(
  database: Kysely<DB>,
  config: Config,
  userId: string | null,
): Promise<{ allowed: boolean; reason?: string }> {
  // No user — require auth for NSFW (no DB roundtrip).
  if (!userId) {
    return { allowed: false, reason: "auth_required", };
  }

  const inputs = await loadGateInputs(database, [userId,],);
  return evaluateNsfwBase(effectiveNsfwConfig(config.nsfw,), inputs.get(userId,),);
}

/**
 * Check if a character (actor) has NSFW content that requires gating.
 * @param database
 * @param actorId
 * @returns {Promise<ContentRating>}
 */
export async function getActorContentRating(
  database: Kysely<DB>,
  actorId: string,
): Promise<ContentRating> {
  const actor = await database
    .selectFrom("actors",)
    .select("content_rating",)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  return actor ? (actor.content_rating as ContentRating) : "sfw";
}

/**
 * Check if intimacy level is sufficient for NSFW content.
 *
 * Returns the current intimacy score and whether it meets the threshold.
 * @param database
 * @param actorId
 * @param targetActorId
 * @param worldId
 * @returns {Promise<{ sufficient: boolean; score: number; threshold: number; }>}
 */
export async function checkIntimacyForNsfw(
  database: Kysely<DB>,
  actorId: string,
  targetActorId: string,
  worldId: string | null = null,
): Promise<{ sufficient: boolean; score: number; threshold: number }> {
  const pair = await database
    .selectFrom("character_intimacy",)
    .select("score",)
    .where("actor_id", "=", actorId,)
    .where("target_actor_id", "=", targetActorId,)
    .where("world_id", "is", worldId,)
    .executeTakeFirst();

  const score = pair?.score ?? 0;
  return {
    sufficient: score >= NSFW_INTIMACY_THRESHOLD,
    score,
    threshold: NSFW_INTIMACY_THRESHOLD,
  };
}

/**
 * Resolve the distinct human user accounts backing a chat's participants
 * (via `actors.user_id`). AI-only actors have no backing user and are
 * skipped.
 * @param database
 * @param chatId
 * @returns {Promise<string[]>}
 */
export async function getChatParticipantUserIds(
  database: Kysely<DB>,
  chatId: string,
): Promise<string[]> {
  const rows = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select("actors.user_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .execute();

  const seen = new Set<string>();
  for (const r of rows) {
    if (r.user_id !== null) { seen.add(r.user_id,); }
  }

  return [...seen,];
}
