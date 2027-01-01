// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Story / quest route validation schemas.
 */

import { t, } from "elysia";
import { Name, OptionalId, QuestCategorySchema, QuestTypeSchema, TurnTypeSchema, } from "./primitives";
import { QuestNarrativeHookSchema, QuestRewardSchema, } from "./quests";

// ── Story / Quest routes ───────────────────────────────────

export const StoryTurnCreateBody = t.Object({
  type: TurnTypeSchema,
  content: t.String({ minLength: 1, maxLength: 20_000, },),
  actorId: OptionalId,
},);

export const QuestCreateBody = t.Object({
  name: Name,
  type: t.Optional(QuestTypeSchema,),
  category: t.Optional(QuestCategorySchema,),
  description: t.Optional(t.Nullable(t.String(),),),
  priority: t.Optional(t.Integer(),),
  target: t.Optional(t.Integer({ minimum: 1, },),),
  deadline: t.Optional(t.Nullable(t.String(),),),
  rewards: t.Optional(t.Nullable(QuestRewardSchema,),),
  narrativeHooks: t.Optional(t.Nullable(t.Array(QuestNarrativeHookSchema,),),),
  giverActorId: t.Optional(t.Nullable(t.String(),),),
  assigneeActorId: t.Optional(t.Nullable(t.String(),),),
},);
