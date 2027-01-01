// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Wardrobe / outfit validation schemas (Elysia TypeBox).
 *
 * Covers wardrobe item CRUD, inventory-instance bindings, chat/scene
 * outfit overrides, location→outfit rules, outfit-scoped avatar
 * generation, and context-aware outfit resolution.
 */
import { t, } from "elysia";
import { CONSTRAINTS, } from "../../characters/validator/constants";

// Repo-sourced caps: outfit name/descriptor/id already exist in the character
// card validator; id/tag values use the 64-char cap shared by sibling request
// schemas (chat.ts actorId, comfyui-builder.ts chatId, asset-tags.ts tag);
// prompts use the generation MAX_PROMPT cap (image-gen-route.ts).
const MAX_OUTFIT_NAME_LENGTH = CONSTRAINTS["outfit_name"]?.maxLength ?? 64;
const MAX_OUTFIT_DESCRIPTOR_LENGTH = CONSTRAINTS["outfit_descriptor"]?.maxLength ?? 2000;
const MAX_OUTFIT_ID_LENGTH = CONSTRAINTS["outfit_id"]?.maxLength ?? 64;
const MAX_ID_LENGTH = 64;
const MAX_TAG_LENGTH = 64;
const MAX_PROMPT_LENGTH = 2_000;

/** Fields shared by the wardrobe item create + update bodies. */
const ItemOptionalProps = {
  descriptor: t.Optional(t.String({ maxLength: MAX_OUTFIT_DESCRIPTOR_LENGTH, },),),
  tags: t.Optional(t.Array(t.String({ maxLength: MAX_TAG_LENGTH, },),),),
  sort_order: t.Optional(t.Number(),),
};

/** Body for creating a wardrobe item. */
export const WardrobeItemCreateBody = t.Object({
  name: t.String({ minLength: 1, maxLength: MAX_OUTFIT_NAME_LENGTH, },),
  ...ItemOptionalProps,
  /** World template scope; omitted = actor-personal item. */
  world_id: t.Optional(t.String({ maxLength: MAX_ID_LENGTH, },),),
},);

/** Body for updating a wardrobe item (partial). */
export const WardrobeItemUpdateBody = t.Object({
  name: t.Optional(t.String({ minLength: 1, maxLength: MAX_OUTFIT_NAME_LENGTH, },),),
  ...ItemOptionalProps,
},);

/** Body for binding an inventory item instance into an outfit. */
export const WardrobeBindBody = t.Object({
  item_instance_id: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
},);

/** Body for the chat/scene outfit override; null clears the override. */
export const ChatOutfitOverrideBody = t.Object({
  actor_id: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
  outfit_id: t.Nullable(t.String({ maxLength: MAX_OUTFIT_ID_LENGTH, },),),
},);

/** Body for replacing the location→outfit rule map in one world. */
export const LocationOutfitBindingsBody = t.Object({
  // TypeBox Record cannot constrain property names, so location keys stay
  // unbounded (residual); values are outfit ids.
  bindings: t.Record(t.String(), t.String({ maxLength: MAX_OUTFIT_ID_LENGTH, },),),
},);

/** Prompt knobs shared by the batch and single outfit-generation bodies. */
const OutfitGeneratePromptProps = {
  prompt_prefix: t.Optional(t.String({ maxLength: MAX_PROMPT_LENGTH, },),),
  negative_prompt: t.Optional(t.String({ maxLength: MAX_PROMPT_LENGTH, },),),
  /** Re-roll the (emotion, outfit) slots instead of appending. */
  replace: t.Optional(t.Boolean(),),
  /** Explicit base seed for the batch; each emotion slot adds its stable ordinal. */
  seed: t.Optional(t.Integer(),),
};

/** Body for outfit-scoped batch emotion-avatar generation. */
export const OutfitGenerateBody = t.Object({
  base_avatar_id: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
  emotions: t.Optional(t.Array(t.String({ maxLength: MAX_TAG_LENGTH, },),),),
  ...OutfitGeneratePromptProps,
},);

/** Body for a single (emotion, outfit) slot generation. */
export const OutfitGenerateSingleBody = t.Object({
  base_avatar_id: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
  emotion: t.String({ minLength: 1, maxLength: MAX_TAG_LENGTH, },),
  ...OutfitGeneratePromptProps,
},);

/** Body for context-aware outfit + avatar resolution (selection v2). */
export const OutfitResolveBody = t.Object({
  emotion: t.Optional(t.String({ maxLength: MAX_TAG_LENGTH, },),),
  mood: t.Optional(t.String({ maxLength: MAX_TAG_LENGTH, },),),
  action: t.Optional(t.String({ maxLength: MAX_TAG_LENGTH, },),),
  location: t.Optional(t.String({ maxLength: MAX_TAG_LENGTH, },),),
  time: t.Optional(t.String({ maxLength: MAX_TAG_LENGTH, },),),
  outfit: t.Optional(t.String({ maxLength: MAX_TAG_LENGTH, },),),
  worldId: t.Optional(t.String({ maxLength: MAX_ID_LENGTH, },),),
  chatId: t.Optional(t.String({ maxLength: MAX_ID_LENGTH, },),),
  locationId: t.Optional(t.String({ maxLength: MAX_ID_LENGTH, },),),
  outfitId: t.Optional(t.Nullable(t.String({ maxLength: MAX_OUTFIT_ID_LENGTH, },),),),
},);

/** Params for wardrobe item routes. */
export const WardrobeItemParams = t.Object({
  actorId: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
  itemId: t.String({ minLength: 1, maxLength: MAX_OUTFIT_ID_LENGTH, },),
},);

/** Params for binding routes (item + binding row). */
export const WardrobeBindingParams = t.Object({
  actorId: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
  itemId: t.String({ minLength: 1, maxLength: MAX_OUTFIT_ID_LENGTH, },),
  bindingId: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
},);

/** Params for chat override routes (wardrobe). */
export const WardrobeChatParams = t.Object({
  id: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
},);

/** Params for actor-only wardrobe routes (list/create/resolve). */
export const WardrobeActorParams = t.Object({
  actorId: t.String({ minLength: 1, maxLength: MAX_ID_LENGTH, },),
},);
