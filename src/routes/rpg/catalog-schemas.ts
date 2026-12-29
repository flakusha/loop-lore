// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared TypeBox bodies for the bestiary catalog route module. */
import { t, } from "elysia";
import { BESTIARY_CATEGORIES, } from "../../rpg/bestiary-catalog";

/** Category vocabulary, mirrored from `BESTIARY_CATEGORIES`. */
export const bestiaryCategorySchema = t.Union(
  BESTIARY_CATEGORIES.map((category,) => t.Literal(category,)),
);

/** Behaviour profile, mirroring `validateBestiaryBehaviour`'s contract. */
export const behaviourBody = t.Object({
  aggressiveness: t.Number({ minimum: 0, maximum: 1, },),
  intellect: t.Number({ minimum: 0, maximum: 1, },),
  friendliness: t.Number({ minimum: 0, maximum: 1, },),
  diet: t.String({ minLength: 1, },),
  schedule: t.String({ minLength: 1, },),
  territorial: t.Boolean(),
  pack: t.Integer({ minimum: 1, },),
},);

export const catalogEntryBody = t.Object({
  name: t.String({ minLength: 1, },),
  category: bestiaryCategorySchema,
  description: t.Optional(t.Union([t.String(), t.Null(),],),),
  behaviour: t.Optional(behaviourBody,),
  stats: t.Optional(t.Record(t.String(), t.Number(),),),
  lootTableId: t.Optional(t.Union([t.String(), t.Null(),],),),
  xpReward: t.Optional(t.Union([t.Integer(), t.Null(),],),),
  questIds: t.Optional(t.Array(t.String(),),),
  habitat: t.Optional(t.Record(t.String(), t.Any(),),),
  generation: t.Optional(t.Record(t.String(), t.Any(),),),
},);

export const catalogEntryPatchBody = t.Partial(catalogEntryBody,);

export const catalogWorldParams = t.Object({ worldId: t.String(), },);

export const catalogEntryParams = t.Object({
  worldId: t.String(),
  entryId: t.String(),
},);

export const catalogLocationParams = t.Object({
  worldId: t.String(),
  locationId: t.String(),
},);
