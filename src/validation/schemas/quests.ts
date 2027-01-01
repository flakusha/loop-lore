// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Quest route validation schemas.
 */

import { t, } from "elysia";
import { QuestCategorySchema, WorldEventTypeSchema, } from "./primitives";

// ── Quest schemas ─────────────────────────────────────────

const QuestRewardItem = t.Object({
  itemId: t.String(),
  quantity: t.Number(),
},);

const QuestWorldChange = t.Object({
  type: WorldEventTypeSchema,
  actorId: t.Optional(t.String(),),
  locationId: t.Optional(t.String(),),
  timestamp: t.String(),
  data: t.Record(t.String(), t.Unknown(),),
  description: t.String(),
},);

export const QuestRewardSchema = t.Object({
  xp: t.Optional(t.Number(),),
  items: t.Optional(t.Array(QuestRewardItem,),),
  worldChanges: t.Optional(t.Array(QuestWorldChange,),),
  loreUnlocks: t.Optional(t.Array(t.String(),),),
  unlockQuests: t.Optional(t.Array(t.String(),),),
},);

export const QuestNarrativeHookSchema = t.Object({
  progress: t.Number({ minimum: 0, },),
  narrative: t.String({ minLength: 1, },),
},);

export const QuestUpdateBody = t.Object({
  name: t.Optional(t.String(),),
  description: t.Optional(t.Nullable(t.String(),),),
  priority: t.Optional(t.Integer(),),
  target: t.Optional(t.Integer({ minimum: 1, },),),
  deadline: t.Optional(t.Nullable(t.String(),),),
  rewards: t.Optional(t.Nullable(QuestRewardSchema,),),
  narrativeHooks: t.Optional(t.Nullable(t.Array(QuestNarrativeHookSchema,),),),
  giverActorId: t.Optional(t.Nullable(t.String(),),),
  assigneeActorId: t.Optional(t.Nullable(t.String(),),),
},);

// Handler (src/routes/quests/handlers.ts handleProgress) and the quests view
// (advanceQuest) both speak `delta` (+ optional chatId / sourceMessageId);
// nothing sends or reads the old `progress` body field.
export const QuestProgressBody = t.Object({
  delta: t.Optional(t.Number({ minimum: 1, },),),
  chatId: t.Optional(t.String(),),
  sourceMessageId: t.Optional(t.String(),),
},);

export const QuestResponse = t.Object({
  id: t.String({ format: "uuid", },),
  name: t.String(),
  type: t.String(),
  category: QuestCategorySchema,
  status: t.String(),
  progress: t.Number(),
  target: t.Number(),
  rewards: t.String(),
  narrative_hooks: t.String(),
  created_at: t.String(),
  updated_at: t.String(),
},);
