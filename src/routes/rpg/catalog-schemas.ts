// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared TypeBox bodies for the bestiary catalog route module. */
import { t, } from "elysia";
import { BESTIARY_CATEGORIES, REPOPULATION_MODES, } from "../../rpg/bestiary-catalog";

/** Category vocabulary, mirrored from `BESTIARY_CATEGORIES`. */
export const bestiaryCategorySchema = t.Union(
  BESTIARY_CATEGORIES.map((category,) => t.Literal(category,)),
);

/** Repopulation rule, mirroring `validateRepopulationRule`'s contract —
 *  all four fields required, no defaults. */
export const repopulationRuleSchema = t.Object({
  mode: t.Union(REPOPULATION_MODES.map((mode,) => t.Literal(mode,)),),
  interval: t.Integer({ minimum: 1, },),
  cap: t.Integer({ minimum: 0, },),
  probabilityPerTick: t.Number({ minimum: 0, maximum: 1, },),
},);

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
  /** `generation_json` object: sibling keys (e.g. `defaultPopulation`) are
   *  allowed alongside the validated `repopulation` rule. */
  generation: t.Optional(t.Object({ repopulation: t.Optional(repopulationRuleSchema,), },),),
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
