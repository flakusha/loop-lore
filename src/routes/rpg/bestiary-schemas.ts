// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared TypeBox bodies for the bestiary route modules. */
import { t, } from "elysia";
import { MonsterAlignment, MonsterCategory, MonsterDifficulty, MonsterSize, } from "../../db/enums-story";

export const lootEntrySchema = t.Object({
  itemId: t.String(),
  chance: t.Number({ minimum: 0, maximum: 1, },),
  quantity: t.Optional(t.Integer({ minimum: 1, },),),
},);

export const templateBody = t.Object({
  name: t.String({ minLength: 1, },),
  category: t.Enum(MonsterCategory,),
  subcategory: t.Optional(t.Union([t.String(), t.Null(),],),),
  size: t.Optional(t.Enum(MonsterSize,),),
  alignment: t.Optional(t.Enum(MonsterAlignment,),),
  difficulty: t.Optional(t.Enum(MonsterDifficulty,),),
  stats: t.Optional(t.Record(t.String(), t.Number(),),),
  lootTable: t.Optional(t.Array(lootEntrySchema,),),
  territorial: t.Optional(t.Boolean(),),
  nocturnal: t.Optional(t.Boolean(),),
  packSize: t.Optional(t.Integer({ minimum: 1, },),),
  behavior: t.Optional(t.Record(t.String(), t.Number(),),),
},);

export const spawnBody = t.Object({
  locationId: t.String(),
  templateId: t.String(),
  territory: t.Object({ centerX: t.Number(), centerY: t.Number(), radius: t.Number({ minimum: 0, },), },),
  despawnAt: t.Optional(t.Union([t.String(), t.Null(),],),),
  rngSeed: t.Optional(t.Integer(),),
},);

export const worldParams = t.Object({ worldId: t.String(), },);
