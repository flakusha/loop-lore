// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { CharacterInternalTraitsService, } from "../../characters/services/internal-traits";
import { createTestActors, createTestWorld, } from "../../characters/services/test-helpers";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { DEFAULT_OWNER_INPUTS, resolveOwnerInjectionInputs, } from "./inputs";
import { DEFAULT_COMFORT, } from "./types";

describe("resolveOwnerInjectionInputs", () => {
  test("derives owner-scoped inputs and preserves neutral defaults", async () => {
    const fixture = await createTestDb();
    try {
      const { db, } = fixture;
      const { actorId: viewerId, } = await createTestActors(db, "viewer-actor",);
      const { actorId: ownerId, } = await createTestActors(db, "owner-actor",);
      const { actorId: otherOwnerId, } = await createTestActors(db, "other-owner-actor",);
      const worldId = await createTestWorld(db, "world-1",);
      const now = new Date().toISOString();

      await db.insertInto("character_intimacy",).values({
        id: "intimacy-1",
        actor_id: viewerId,
        target_actor_id: ownerId,
        world_id: worldId,
        score: 82,
        action_history: "[]",
        unlocked_thresholds: "[]",
        created_at: now,
        updated_at: now,
      },).execute();

      await db.insertInto("character_mood",).values({
        id: "mood-1",
        actor_id: ownerId,
        world_id: worldId,
        happiness: 100,
        base_mood: "happy",
        current_mood: "happy",
        mood_stability: 0.5,
        expression_modifiers: "{}",
        last_mood_change: now,
        created_at: now,
        updated_at: now,
      },).execute();

      await new CharacterInternalTraitsService(db,).upsert(ownerId, {
        autonomyPreferences: { group_comfort: 90, solo_comfort: 20, },
      },);

      const group = await resolveOwnerInjectionInputs(db, viewerId, ownerId, worldId, false,);
      expect(group.averageIntimacy,).toBe(82,);
      expect(group.moodModifier,).toBe(1,);
      expect(group.comfort.sharingWillingness,).toBe(0.9,);
      expect(group.comfort.moodModifier,).toBe(1,);
      expect(group.comfort.secretSharingProbability,).toBe(DEFAULT_COMFORT.secretSharingProbability,);

      const privateChat = await resolveOwnerInjectionInputs(db, viewerId, ownerId, worldId, true,);
      expect(privateChat.comfort.sharingWillingness,).toBe(0.2,);

      const missing = await resolveOwnerInjectionInputs(db, viewerId, otherOwnerId, worldId, true,);
      expect(missing,).toEqual(DEFAULT_OWNER_INPUTS,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});
