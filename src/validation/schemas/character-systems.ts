// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character systems route validation schemas (admin overrides, mood, traits,
 * relationships, availability, licensing, avatars, emotions, export/import).
 */

import { t, } from "elysia";
import { AvatarSelectionRule, } from "../../db/enums";

// Shared caps for user-supplied strings, kept consistent with sibling schemas:
// enum-like tokens use 32 (image-edit backend, model-download role), short
// ids/labels/timestamps use 64 (chat actorId, image-edit chatId), reasons 1000
// (ReviewDecisionBody), URLs 2048 (music-links, character-sources), context
// text 4096 (nsfw), and descriptions 5000 (world-state, character validator).
const MAX_TOKEN = 32;
const MAX_SHORT = 64;
const MAX_REASON = 1000;
const MAX_URL = 2048;
const MAX_CONTEXT = 4096;
const MAX_TEXT = 5000;

// ── Character systems schemas ─────────────────────────────

export const AdminOverrideCreateBody = t.Object({
  action: t.String({ maxLength: MAX_TOKEN, },),
  visibility_override: t.Optional(t.String({ maxLength: MAX_TOKEN, },),),
  license_override: t.Optional(t.String({ maxLength: MAX_TOKEN, },),),
  reason: t.Optional(t.String({ maxLength: MAX_REASON, },),),
  expires_at: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
},);

export const MoodCreateBody = t.Object({
  happiness: t.Optional(t.Number({ minimum: 0, maximum: 100, },),),
  expression: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  baseMood: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  worldId: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  moodStability: t.Optional(t.Number(),),
},);

export const MoodUpdateBody = t.Object({
  happiness: t.Optional(t.Number({ minimum: 0, maximum: 100, },),),
  expression: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  currentMood: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  moodStability: t.Optional(t.Number(),),
  worldId: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  expressionModifiers: t.Optional(t.Record(t.String(), t.Number(),),),
},);

export const MoodDeltaBody = t.Object({
  delta: t.Number(),
  reason: t.Optional(t.String({ maxLength: MAX_REASON, },),),
  worldId: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
},);

export const MoodEventBody = t.Object({
  eventType: t.String({ maxLength: MAX_SHORT, },),
  intensity: t.Optional(t.Number(),),
  details: t.Optional(t.String({ maxLength: MAX_TEXT, },),),
  source: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  sourceId: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  worldId: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  happinessDelta: t.Optional(t.Number(),),
  moodOverride: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
},);

export const MoodStateResponse = t.Object({
  id: t.String(),
  actorId: t.String(),
  worldId: t.Nullable(t.String(),),
  happiness: t.Number(),
  baseMood: t.String(),
  currentMood: t.String(),
  moodStability: t.Number(),
  expressionModifiers: t.Record(t.String(), t.Number(),),
  lastMoodChange: t.String(),
},);

// Type aliases for backward compatibility
/**
 *
 */
export type MoodCreateInput = typeof MoodCreateBody.static;
/**
 *
 */
export type MoodUpdateInput = typeof MoodUpdateBody.static;
/**
 *
 */
export type MoodEventInput = typeof MoodEventBody.static;

export const TraitCreateBody = t.Object({
  trait_category: t.String({ maxLength: MAX_SHORT, },),
  trait_name: t.String({ minLength: 1, maxLength: MAX_SHORT, },),
  value: t.Any(),
},);
/**
 *
 */
export type TraitCreateInput = { category: string; name: string; value: string };

export const TraitUpdateBody = t.Object({
  value: t.Any(),
},);
/**
 *
 */
export type TraitUpdateInput = { name: string; value: string };

export const WorldTraitCreateBody = t.Object({
  trait_category: t.String({ maxLength: MAX_SHORT }),
  trait_name: t.String({ minLength: 1, maxLength: MAX_SHORT }),
  value: t.Any(),
});
/**
 *
 */
export type WorldTraitCreateInput = { category: string; name: string; value: string; worldId: string };

export const LocationTraitCreateBody = t.Object({
  trait_category: t.String({ maxLength: MAX_SHORT }),
  trait_name: t.String({ minLength: 1, maxLength: MAX_SHORT }),
  value: t.Any(),
});
/**
 *
 */
export type LocationTraitCreateInput = {
  category: string;
  name: string;
  value: string;
  locationId: string;
  bonus?: number;
  penalty?: number;
  effects?: string;
};

export const LocationTraitUpdateBody = t.Object({
  value: t.Any(),
},);
/**
 *
 */
export type LocationTraitUpdateInput = {
  name: string;
  value: string;
  bonus?: number;
  penalty?: number;
  effects?: string;
};

export const TraitResponse = t.Object({
  id: t.String({ format: "uuid", },),
  actor_id: t.String(),
  trait_category: t.String(),
  trait_name: t.String(),
  value: t.Any(),
  created_at: t.String(),
},);

export const AvatarCreateBody = t.Object({
  emotion: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  mood: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  image_url: t.Optional(t.String({ maxLength: MAX_URL, },),),
},);

export const AvatarUpdateBody = t.Object({
  emotion: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  mood: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  image_url: t.Optional(t.String({ maxLength: MAX_URL, },),),
},);

export const AvatarSelectBody = t.Object({
  avatar_id: t.String({ format: "uuid", },),
},);

// Default-free literal union: t.UnionEnum bakes its first member as a default,
// which would overwrite an omitted override. Mirrors AvatarSelectionRule.
const AvatarSelectionRuleSchema = t.Union([
  t.Literal(AvatarSelectionRule.EmotionFirst,),
  t.Literal(AvatarSelectionRule.MoodFirst,),
  t.Literal(AvatarSelectionRule.ActionFirst,),
  t.Literal(AvatarSelectionRule.ContextFirst,),
  t.Literal(AvatarSelectionRule.Weighted,),
  t.Literal(AvatarSelectionRule.Random,),
  t.Literal(AvatarSelectionRule.Fixed,),
],);

// fallback_avatar_id has no DB column and is silently ignored, so reject it at
// the boundary. t.Never() (not additionalProperties: false) keeps unknown keys
// visible to the validator instead of letting Elysia strip them.
export const AvatarConfigBody = t.Object({
  selection_rule_override: t.Optional(AvatarSelectionRuleSchema,),
}, { additionalProperties: t.Never(), },);

export const WorldAvatarConfigBody = t.Object({
  selection_rule_override: t.Optional(AvatarSelectionRuleSchema,),
}, { additionalProperties: t.Never(), },);

export const AvatarResponse = t.Object({
  id: t.String({ format: "uuid", },),
  actor_id: t.String(),
  emotion: t.Optional(t.String(),),
  mood: t.Optional(t.String(),),
  image_url: t.Optional(t.String(),),
  created_at: t.String(),
},);

export const WorldAvatarConfigResponse = t.Object({
  id: t.String({ format: "uuid", },),
  worldId: t.String({ format: "uuid", },),
  actorId: t.String({ format: "uuid", },),
  selectionRuleOverride: t.Optional(AvatarSelectionRuleSchema,),
  weightsOverride: t.Optional(t.Record(t.String(), t.Number(),),),
},);

export const ActorIdAssetIdParams = t.Object({
  actorId: t.String({ format: "uuid", },),
  assetId: t.String({ format: "uuid", },),
},);
export const ActorIdAvatarIdParams = t.Object({
  actorId: t.String({ format: "uuid", },),
  avatarId: t.String({ format: "uuid", },),
},);

export const ActorIdAvatarParams = t.Object({
  actorId: t.String({ format: "uuid", },),
},);

export const WorldActorParams = t.Object({
  worldId: t.String({ format: "uuid", },),
  actorId: t.String({ format: "uuid", },),
},);

// The handler upserts by `character_emotions.emotion_id` (FK → emotions.id),
// so the body carries the emotion definition's id — not its name. The column
// is a 0-1 scale (default 0.5), so the body is bounded to the same range.
export const CharacterEmotionBody = t.Object({
  emotionId: t.String({ format: "uuid", }),
  intensity: t.Optional(t.Number({ minimum: 0, maximum: 1, }),),
  context: t.Optional(t.String({ maxLength: MAX_CONTEXT, },),),
  expiresAt: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
},);

export const EmotionDefinitionCreateBody = t.Object({
  name: t.String({ minLength: 1, maxLength: MAX_SHORT, },),
  displayName: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  category: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  valence: t.Optional(t.Number(),),
  arousal: t.Optional(t.Number(),),
  icon: t.Optional(t.Nullable(t.String({ maxLength: MAX_URL, },),),),
},);

// Route paths name the segment `:emotionId` and the handlers read
// `ctx.params.emotionId`; declaring `emotionName` here left that param
// unvalidated-and-undefined, so every emotion GET/DELETE 422'd.
export const ActorEmotionParams = t.Object({
  actorId: t.String({ format: "uuid", },),
  emotionId: t.String({ format: "uuid", },),
},);

export const CharacterSystemsExportBody = t.Object({
  worldId: t.Optional(t.String({ maxLength: MAX_SHORT, },),),
  includeTraits: t.Optional(t.Boolean(),),
  includeMood: t.Optional(t.Boolean(),),
  includeRelationships: t.Optional(t.Boolean(),),
  includeAvatars: t.Optional(t.Boolean(),),
  includeLicensing: t.Optional(t.Boolean(),),
  includeAvailability: t.Optional(t.Boolean(),),
  includeWorldSetup: t.Optional(t.Boolean(),),
},);

export const CharacterSystemsImportUrlBody = t.Object({
  url: t.String({ format: "uri", maxLength: MAX_URL, },),
  actor_id: t.Optional(t.String({ format: "uuid", },),),
},);
