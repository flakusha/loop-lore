// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Owner-scoped inputs for memory injection gates.
 *
 * Reads persisted intimacy, mood, and internal-trait comfort for one memory
 * owner. Missing rows fall back to the previous neutral defaults so existing
 * prompt behavior is unchanged until data exists.
 */
import type { Kysely, } from "kysely";
import { CharacterInternalTraitsService, } from "../../characters/services/internal-traits";
import { MoodService, } from "../../characters/services/mood-service";
import type { DB, } from "../../db/schema";
import {
  DEFAULT_COMFORT,
  type MemoryComfort,
  type OwnerInjectionInputs,
} from "./types";

/** Neutral inputs used when no persisted rows exist for an owner. */
export const DEFAULT_OWNER_INPUTS: OwnerInjectionInputs = {
  averageIntimacy: 50,
  moodModifier: 0,
  comfort: DEFAULT_COMFORT,
};

/**
 * Resolve owner-scoped gate inputs for one memory owner.
 *
 * Mapping:
 * - intimacy: `character_intimacy` pair (viewer -> owner) in the chat's world.
 * - mood: owner `character_mood.happiness` mapped from 0-100 to -1..+1.
 * - comfort: owner internal-trait comfort mapped to willingness to share;
 *   solo comfort in private chats, group comfort otherwise.
 * @param db
 * @param viewerId - Current prompt actor (reader of the memory)
 * @param ownerId - Owner of the candidate memory
 * @param worldId - Current chat world scope
 * @param isPrivateChat - One-on-one chat flag
 * @returns Resolved owner inputs, with neutral defaults for missing rows
 */
export async function resolveOwnerInjectionInputs(
  db: Kysely<DB>,
  viewerId: string,
  ownerId: string,
  worldId: string | null,
  isPrivateChat: boolean,
): Promise<OwnerInjectionInputs> {
  const pair = await db
    .selectFrom("character_intimacy",)
    .select(["score",],)
    .where("actor_id", "=", viewerId,)
    .where("target_actor_id", "=", ownerId,)
    .where("world_id", "is", worldId,)
    .executeTakeFirst();

  const averageIntimacy = pair
    ? Math.max(0, Math.min(100, pair.score,),)
    : DEFAULT_OWNER_INPUTS.averageIntimacy;

  const mood = await MoodService(db,).getMood(ownerId, worldId ?? undefined,);
  const moodModifier = mood
    ? Math.max(-1, Math.min(1, (mood.happiness - 50) / 50,),)
    : DEFAULT_OWNER_INPUTS.moodModifier;

  const traits = await new CharacterInternalTraitsService(db,).get(ownerId,);
  const rawComfort = traits
    ? isPrivateChat
      ? traits.autonomyPreferences?.solo_comfort
      : traits.autonomyPreferences?.group_comfort
    : undefined;

  const comfort: MemoryComfort = {
    ...DEFAULT_OWNER_INPUTS.comfort,
    moodModifier,
    ...(typeof rawComfort === "number" && Number.isFinite(rawComfort,)
      ? { sharingWillingness: Math.max(0, Math.min(1, rawComfort / 100,),), }
      : {}),
  };

  return { averageIntimacy, moodModifier, comfort, };
}
