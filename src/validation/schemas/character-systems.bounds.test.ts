// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounds regression tests for character-systems request schemas. */
import { describe, expect, test, } from "bun:test";
import type { TSchema, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import {
  AdminOverrideCreateBody,
  AvatarConfigBody,
  AvatarCreateBody,
  AvatarUpdateBody,
  CharacterEmotionBody,
  CharacterSystemsExportBody,
  CharacterSystemsImportUrlBody,
  EmotionDefinitionCreateBody,
  LocationTraitCreateBody,
  MoodCreateBody,
  MoodDeltaBody,
  MoodEventBody,
  MoodUpdateBody,
  TraitCreateBody,
  WorldAvatarConfigBody,
  WorldTraitCreateBody,
} from "./character-systems";

const UUID = "123e4567-e89b-12d3-a456-426614174000";

interface BoundsCase {
  name: string;
  schema: TSchema;
  base: Record<string, unknown>;
  field: string;
  sample: string;
  maxLength: number;
}

const CASES: BoundsCase[] = [
  // AdminOverrideCreateBody
  { name: "AdminOverrideCreateBody.action", schema: AdminOverrideCreateBody, base: { action: "ban", }, field: "action", sample: "approve", maxLength: 32, },
  { name: "AdminOverrideCreateBody.visibility_override", schema: AdminOverrideCreateBody, base: { action: "ban", }, field: "visibility_override", sample: "public", maxLength: 32, },
  { name: "AdminOverrideCreateBody.license_override", schema: AdminOverrideCreateBody, base: { action: "ban", }, field: "license_override", sample: "cc0", maxLength: 32, },
  { name: "AdminOverrideCreateBody.reason", schema: AdminOverrideCreateBody, base: { action: "ban", }, field: "reason", sample: "looks good", maxLength: 1000, },
  { name: "AdminOverrideCreateBody.expires_at", schema: AdminOverrideCreateBody, base: { action: "ban", }, field: "expires_at", sample: "2027-01-01T00:00:00.000Z", maxLength: 64, },
  // MoodCreateBody
  { name: "MoodCreateBody.expression", schema: MoodCreateBody, base: {}, field: "expression", sample: "happy", maxLength: 64, },
  { name: "MoodCreateBody.baseMood", schema: MoodCreateBody, base: {}, field: "baseMood", sample: "happy", maxLength: 64, },
  { name: "MoodCreateBody.worldId", schema: MoodCreateBody, base: {}, field: "worldId", sample: UUID, maxLength: 64, },
  // MoodUpdateBody
  { name: "MoodUpdateBody.expression", schema: MoodUpdateBody, base: {}, field: "expression", sample: "happy", maxLength: 64, },
  { name: "MoodUpdateBody.currentMood", schema: MoodUpdateBody, base: {}, field: "currentMood", sample: "excited", maxLength: 64, },
  { name: "MoodUpdateBody.worldId", schema: MoodUpdateBody, base: {}, field: "worldId", sample: UUID, maxLength: 64, },
  // MoodDeltaBody
  { name: "MoodDeltaBody.reason", schema: MoodDeltaBody, base: { delta: 10, }, field: "reason", sample: "mood shift", maxLength: 1000, },
  { name: "MoodDeltaBody.worldId", schema: MoodDeltaBody, base: { delta: 10, }, field: "worldId", sample: UUID, maxLength: 64, },
  // MoodEventBody
  { name: "MoodEventBody.eventType", schema: MoodEventBody, base: { eventType: "positive", source: "test", }, field: "eventType", sample: "quest_completed", maxLength: 64, },
  { name: "MoodEventBody.details", schema: MoodEventBody, base: { eventType: "positive", source: "test", }, field: "details", sample: "a short note", maxLength: 5000, },
  { name: "MoodEventBody.source", schema: MoodEventBody, base: { eventType: "positive", source: "test", }, field: "source", sample: "chat", maxLength: 64, },
  { name: "MoodEventBody.sourceId", schema: MoodEventBody, base: { eventType: "positive", source: "test", }, field: "sourceId", sample: "quest-001", maxLength: 64, },
  { name: "MoodEventBody.worldId", schema: MoodEventBody, base: { eventType: "positive", source: "test", }, field: "worldId", sample: UUID, maxLength: 64, },
  { name: "MoodEventBody.moodOverride", schema: MoodEventBody, base: { eventType: "positive", source: "test", }, field: "moodOverride", sample: "happy", maxLength: 64, },
  // TraitCreateBody
  { name: "TraitCreateBody.trait_category", schema: TraitCreateBody, base: { trait_category: "skill", trait_name: "brave", value: "expert", }, field: "trait_category", sample: "personality", maxLength: 64, },
  { name: "TraitCreateBody.trait_name", schema: TraitCreateBody, base: { trait_category: "skill", trait_name: "brave", value: "expert", }, field: "trait_name", sample: "swordsmanship", maxLength: 64, },
  // WorldTraitCreateBody
  { name: "WorldTraitCreateBody.trait_category", schema: WorldTraitCreateBody, base: { trait_category: "reputation", trait_name: "hero", value: "loved", }, field: "trait_category", sample: "reputation", maxLength: 64, },
  { name: "WorldTraitCreateBody.trait_name", schema: WorldTraitCreateBody, base: { trait_category: "reputation", trait_name: "hero", value: "loved", }, field: "trait_name", sample: "villain", maxLength: 64, },
  // LocationTraitCreateBody
  { name: "LocationTraitCreateBody.trait_category", schema: LocationTraitCreateBody, base: { trait_category: "comfort", trait_name: "comfort", value: "high", }, field: "trait_category", sample: "safety", maxLength: 64, },
  { name: "LocationTraitCreateBody.trait_name", schema: LocationTraitCreateBody, base: { trait_category: "comfort", trait_name: "comfort", value: "high", }, field: "trait_name", sample: "danger", maxLength: 64, },
  // AvatarCreateBody / AvatarUpdateBody
  { name: "AvatarCreateBody.emotion", schema: AvatarCreateBody, base: {}, field: "emotion", sample: "happy", maxLength: 64, },
  { name: "AvatarCreateBody.mood", schema: AvatarCreateBody, base: {}, field: "mood", sample: "calm", maxLength: 64, },
  { name: "AvatarCreateBody.image_url", schema: AvatarCreateBody, base: {}, field: "image_url", sample: "https://example.com/avatar.png", maxLength: 2048, },
  { name: "AvatarUpdateBody.emotion", schema: AvatarUpdateBody, base: {}, field: "emotion", sample: "sad", maxLength: 64, },
  { name: "AvatarUpdateBody.mood", schema: AvatarUpdateBody, base: {}, field: "mood", sample: "stoic", maxLength: 64, },
  { name: "AvatarUpdateBody.image_url", schema: AvatarUpdateBody, base: {}, field: "image_url", sample: "https://example.com/avatar.png", maxLength: 2048, },
  // AvatarConfigBody / WorldAvatarConfigBody
  { name: "AvatarConfigBody.selection_rule_override", schema: AvatarConfigBody, base: {}, field: "selection_rule_override", sample: "mood_first", maxLength: 32, },
  { name: "WorldAvatarConfigBody.selection_rule_override", schema: WorldAvatarConfigBody, base: {}, field: "selection_rule_override", sample: "action_first", maxLength: 32, },
  // CharacterEmotionBody
  { name: "CharacterEmotionBody.context", schema: CharacterEmotionBody, base: { emotionId: UUID, }, field: "context", sample: "tense moment", maxLength: 4096, },
  { name: "CharacterEmotionBody.expiresAt", schema: CharacterEmotionBody, base: { emotionId: UUID, }, field: "expiresAt", sample: "2027-01-01T00:00:00.000Z", maxLength: 64, },
  // EmotionDefinitionCreateBody
  { name: "EmotionDefinitionCreateBody.name", schema: EmotionDefinitionCreateBody, base: { name: "wonder", }, field: "name", sample: "awe", maxLength: 64, },
  { name: "EmotionDefinitionCreateBody.displayName", schema: EmotionDefinitionCreateBody, base: { name: "wonder", }, field: "displayName", sample: "Wonder", maxLength: 64, },
  { name: "EmotionDefinitionCreateBody.category", schema: EmotionDefinitionCreateBody, base: { name: "wonder", }, field: "category", sample: "positive", maxLength: 64, },
  { name: "EmotionDefinitionCreateBody.icon", schema: EmotionDefinitionCreateBody, base: { name: "wonder", }, field: "icon", sample: "sparkles", maxLength: 2048, },
  // CharacterSystemsExportBody / CharacterSystemsImportUrlBody
  { name: "CharacterSystemsExportBody.worldId", schema: CharacterSystemsExportBody, base: {}, field: "worldId", sample: UUID, maxLength: 64, },
  { name: "CharacterSystemsImportUrlBody.url", schema: CharacterSystemsImportUrlBody, base: { url: "https://example.com/card.json", }, field: "url", sample: "https://example.com/card.json", maxLength: 2048, },
];

const oversized = (entry: BoundsCase,): string =>
  entry.sample.startsWith("https://",)
    ? `${entry.sample}${"x".repeat(entry.maxLength,)}`
    : "x".repeat(entry.maxLength + 1,);

describe("character-systems request bounds", () => {
  for (const entry of CASES) {
    test(`${entry.name} accepts a normal value and rejects an oversized one`, () => {
      expect(Value.Check(entry.schema, { ...entry.base, [entry.field]: entry.sample, },),).toBe(true,);
      expect(
        Value.Check(entry.schema, { ...entry.base, [entry.field]: oversized(entry,), },),
      ).toBe(false,);
    },);
  }
});
