// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Story items route validation schemas.
 */

import { t, } from "elysia";

// ── Story items schemas ───────────────────────────────────

export const StoryItemInstanceBody = t.Object({
  itemId: t.String({ format: "uuid", },),
  locationId: t.Optional(t.String({ format: "uuid", },),),
  ownerActorId: t.Optional(t.String({ format: "uuid", },),),
  quantity: t.Optional(t.Number({ minimum: 1, },),),
},);

/** PATCH /worlds/:worldId/item-instances/:instanceId — identity/ownership changes go through transfer. */
export const StoryItemInstanceUpdateBody = t.Object({
  quantity: t.Optional(t.Integer({},),),
  visibility: t.Optional(t.Union([t.Literal("visible",), t.Literal("hidden",),],),),
  currentDurability: t.Optional(t.Integer({},),),
},);

export const StoryItemResponse = t.Object({
  id: t.String({ format: "uuid", },),
  world_id: t.String(),
  item_id: t.String(),
  quantity: t.Number(),
  visibility: t.String(),
  created_at: t.String(),
  // 074: review state. NULL = pending (assistant-generated, not live).
  approved_at: t.Optional(t.Union([t.String(), t.Null(),],),),
},);

export const GenerateStoryItemBody = t.Object({
  templateId: t.Optional(t.String({ minLength: 1, maxLength: 200, })),
  category: t.Optional(t.String({ minLength: 1, maxLength: 50, })),
  rarity: t.Optional(t.String({ minLength: 1, maxLength: 50, })),
  seed: t.Optional(t.String({ minLength: 1, maxLength: 200, })),
  count: t.Optional(t.Integer({ minimum: 1, maximum: 20, })),
});

export const GeneratedStoryItemResponse = t.Object({
  id: t.String(),
  world_id: t.String(),
  name: t.String(),
  category: t.String(),
  rarity: t.String(),
  value: t.Number(),
  weight: t.Number(),
});

export const GenerateStoryItemsResponse = t.Object({
  items: t.Array(GeneratedStoryItemResponse),
});

/** Operator-decided cap on item `description` inputs (definitions and tool params). */
export const ITEM_DESCRIPTION_MAX_LENGTH = 1000;

/** Capped item-description string field, shared by request bodies and tool schemas. */
export const ItemDescription = t.String({ maxLength: ITEM_DESCRIPTION_MAX_LENGTH, },);

export const StoryItemDefinitionCreateBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 200, },),
  description: t.Optional(ItemDescription,),
  category: t.Optional(t.String({ minLength: 1, maxLength: 50, },),),
  rarity: t.Optional(t.String({ minLength: 1, maxLength: 50, },),),
  stackable: t.Optional(t.Boolean(),),
  maxStack: t.Optional(t.Integer({ minimum: 1, },),),
  value: t.Optional(t.Number({ minimum: 0, },),),
  weight: t.Optional(t.Number({ minimum: 0, },),),
  properties: t.Optional(t.Record(t.String(), t.Unknown(),),),
},);

export const StoryItemDefinitionUpdateBody = t.Object({
  name: t.Optional(t.String({ minLength: 1, maxLength: 200, },),),
  description: t.Optional(ItemDescription,),
  category: t.Optional(t.String({ minLength: 1, maxLength: 50, },),),
  rarity: t.Optional(t.String({ minLength: 1, maxLength: 50, },),),
  stackable: t.Optional(t.Boolean(),),
  maxStack: t.Optional(t.Integer({ minimum: 1, },),),
  value: t.Optional(t.Number({ minimum: 0, },),),
  weight: t.Optional(t.Number({ minimum: 0, },),),
  properties: t.Optional(t.Record(t.String(), t.Unknown(),),),
},);
