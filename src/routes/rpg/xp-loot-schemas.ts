// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * XP & Loot request/response body schemas (Elysia `t`).
 *
 * Shared by `xp-loot.ts` (xp + loot generation) and `xp-loot-tables.ts`
 * (loot-table management).
 */
import { t, } from "elysia";

export const RaritySchema = t.Union([
  t.Literal("common",),
  t.Literal("uncommon",),
  t.Literal("rare",),
  t.Literal("epic",),
  t.Literal("legendary",),
  t.Literal("artifact",),
],);

export const LootEntrySchema = t.Object({
  name: t.String(),
  description: t.String(),
  type: t.String(),
  rarity: RaritySchema,
  itemId: t.Optional(t.String(),),
  // Weights are relative probabilities: negative weights corrupt the
  // cumulative walk in rollOneDrop, and the stored loot_entries column is an
  // integer. Bounded like addLootEntry's `weight >= 0` check.
  weight: t.Integer({ minimum: 0, },),
  // Rolled quantity must be a positive integer: rollQuantity returns
  // minQuantity verbatim when min >= max, and persistLoot turns the drop
  // quantity into maxStack / one world_items row per stack chunk.
  minQuantity: t.Integer({ minimum: 1, maximum: 1000, },),
  maxQuantity: t.Integer({ minimum: 1, maximum: 1000, },),
  minLevel: t.Number(),
  goldValue: t.Number(),
  metadata: t.Optional(t.Record(t.String(), t.Unknown(),),),
},);

export const AwardBody = t.Object({
  actorId: t.String(),
  amount: t.Number(),
  source: t.String(),
  description: t.Optional(t.String(),),
  referenceId: t.Optional(t.String(),),
  chatId: t.Optional(t.String(),),
  worldId: t.Optional(t.String(),),
  currentLevel: t.Optional(t.Number(),),
  currentXp: t.Optional(t.Number(),),
},);

export const LevelBody = t.Object({
  xp: t.Number(),
},);

export const NextBody = t.Object({
  currentLevel: t.Number(),
  currentXp: t.Number(),
},);

export const GenerateBody = t.Object({
  entries: t.Array(LootEntrySchema,),
  level: t.Number(),
  // dropCount is the loop bound in generateLoot; capped like the sibling
  // generated-item count (GenerateStoryItemBody.count).
  dropCount: t.Optional(t.Integer({ minimum: 1, maximum: 20, },),),
  // rollOneDrop clamps `roll (1..100) + luckModifier` to [1, 100], so values
  // outside [-100, 100] add nothing; integer keeps the threshold integral.
  luckModifier: t.Optional(t.Integer({ minimum: -100, maximum: 100, },),),
},);

export const PersistBody = t.Object({
  result: t.Object({
    drops: t.Array(t.Object({
      name: t.String(),
      description: t.String(),
      type: t.String(),
      rarity: RaritySchema,
      itemId: t.Optional(t.String(),),
      // persistDrop writes quantity to world_items.quantity and walks
      // chunkQuantity once per stack chunk, so both fractional and unbounded
      // quantities are rejected at the trust boundary.
      quantity: t.Integer({ minimum: 1, maximum: 1000, },),
      goldValue: t.Number(),
      totalGoldValue: t.Number(),
      metadata: t.Optional(t.Record(t.String(), t.Unknown(),),),
    },),),
    totalGoldValue: t.Number(),
    hasRareDrop: t.Boolean(),
    worldItemIds: t.Array(t.String(),),
  },),
  worldId: t.String(),
  actorId: t.Optional(t.String(),),
  locationId: t.Optional(t.String(),),
  defaultCategory: t.Optional(t.String(),),
  ledgerKey: t.Optional(t.String({ minLength: 1, maxLength: 200, },),),
},);

export const RollBody = t.Object({
  characterLevel: t.Optional(t.Number(),),
},);
/** Body of the roll route is optional: existing clients POST without one. */
export const OptionalRollBody = t.Optional(RollBody,);

export const CreateTableBody = t.Object({
  name: t.String(),
  sourceType: t.String(),
  sourceId: t.Optional(t.String(),),
},);

export const AddEntryBody = t.Object({
  itemName: t.String(),
  description: t.Optional(t.String(),),
  itemType: t.String(),
  rarity: t.String(),
  weight: t.Number(),
  minQuantity: t.Optional(t.Number(),),
  maxQuantity: t.Optional(t.Number(),),
  minLevel: t.Optional(t.Number(),),
  metadata: t.Optional(t.Record(t.String(), t.Unknown(),),),
},);
