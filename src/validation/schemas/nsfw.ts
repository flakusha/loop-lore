// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { t, } from "elysia";
import {
  ContentIntensitySchema,
  IntimacyActionTypeSchema,
  NarrativeStyleSchema,
  NsfwEncounterTypeSchema,
  SeductionSkillCategorySchema,
} from "../db-schemas";

export const NsfwIntimacyActionBody = t.Object({
  chatId: t.String({ minLength: 1, maxLength: 36, },),
  actorId: t.String({ minLength: 1, maxLength: 36, },),
  targetActorId: t.String({ minLength: 1, maxLength: 36, },),
  worldId: t.Optional(t.Nullable(t.String({ minLength: 1, maxLength: 36, },),),),
  actionId: t.String({ minLength: 1, maxLength: 128, },),
  actionName: t.String({ minLength: 1, maxLength: 128, },),
  actionType: IntimacyActionTypeSchema,
  delta: t.Number(),
  minIntimacy: t.Optional(t.Number(),),
  requiresConsent: t.Optional(t.Boolean(),),
  context: t.Optional(t.String({ maxLength: 4096, },),),
},);

export const NsfwSeductionAttemptBody = t.Object({
  chatId: t.String({ minLength: 1, maxLength: 36, },),
  actorId: t.String({ minLength: 1, maxLength: 36, },),
  targetId: t.String({ minLength: 1, maxLength: 36, },),
  skillCategory: SeductionSkillCategorySchema,
  approach: t.String({ minLength: 1, maxLength: 512, },),
  worldId: t.Optional(t.Nullable(t.String({ minLength: 1, maxLength: 36, },),),),
  reputationTier: t.Optional(t.String({ maxLength: 64, },),),
  delta: t.Optional(t.Number(),),
  source: t.Optional(t.String({ maxLength: 128, },),),
},);

export const NsfwEncounterCreateBody = t.Object({
  chatId: t.String({ minLength: 1, maxLength: 36, },),
  actorId: t.String({ minLength: 1, maxLength: 36, },),
  worldId: t.Optional(t.Nullable(t.String({ minLength: 1, maxLength: 36, },),),),
  locationId: t.Optional(t.Nullable(t.String({ minLength: 1, maxLength: 36, },),),),
  encounterType: t.Optional(NsfwEncounterTypeSchema,),
  intensity: t.Optional(ContentIntensitySchema,),
  narrativeStyle: t.Optional(NarrativeStyleSchema,),
  participants: t.Array(t.String({ minLength: 1, maxLength: 36, },), { minItems: 1, maxItems: 16, },),
  contentTags: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 64, },), { maxItems: 32, },),),
},);


/**
 * Body of `POST /api/v1/nsfw/consent` — the caller's explicit consent action
 * for one chat. Closed (`additionalProperties: false`): the user id always
 * comes from the session, never from the body.
 *
 * `action` reuses the consent ledger's own vocabulary (`given` / `revoked`)
 * so the handler hands it straight to `recordNsfwConsent` with no mapping
 * layer. A plain `t.Union` of literals — not `t.UnionEnum` — keeps an absent
 * `action` a 422 instead of silently filling it with the first member.
 */
export const NsfwConsentBody = t.Object({
  chatId: t.String({ minLength: 1, maxLength: 36, },),
  action: t.Union([t.Literal("given",), t.Literal("revoked",),],),
  scope: t.Optional(t.String({ maxLength: 64, },),),
  reason: t.Optional(t.String({ maxLength: 500, },),),
}, { additionalProperties: false, },);
