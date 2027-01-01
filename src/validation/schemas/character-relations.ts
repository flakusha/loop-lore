// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character relations route validation schemas — relationships,
 * availability, licensing (all backed by `010_character_systems` tables).
 */

import { t, } from "elysia";

// Enum-token cap (relationship types, event types, license types, availability
// statuses) matching sibling short-token caps (`admin.ts` role 32,
// `admin-federation.ts` mode 64, `model-download.ts` role 32).
const MAX_SHORT_TOKEN_LENGTH = 32;
// Free-form single-line text cap shared with sibling description/reason fields
// (`actors.ts` ReviewDecisionBody.reason 1000, `admin.ts` config description 1000).
const MAX_POLICY_TEXT_LENGTH = 1000;
// Activity restrictions are stored as a JSON string list; 255 matches the
// `MAX_JSON_LIST_ITEM` list-item envelope (`world-state.ts`) and the `Name` cap
// (`primitives.ts`).
const MAX_ACTIVITY_RESTRICTION_LENGTH = 255;
// Free-form custom license text: 1 MiB matches the largest text body the
// validation layer accepts (`AdminSystemConfigImportBody.content` in `admin.ts`,
// `MAX_MESSAGE_CONTENT` in `messages.ts`).
const MAX_CUSTOM_LICENSE_TEXT_LENGTH = 1024 * 1024;

export const RelationshipCreateBody = t.Object({
  target_actor_id: t.String({ format: "uuid", },),
  relationship_type: t.String({ maxLength: MAX_SHORT_TOKEN_LENGTH, },),
  world_id: t.Optional(t.String({ format: "uuid", },),),
  standing: t.Optional(t.Number(),),
  trust: t.Optional(t.Number(),),
  familiarity: t.Optional(t.Number(),),
  is_bidirectional: t.Optional(t.Boolean(),),
  metadata: t.Optional(t.Record(t.String(), t.Any(),),),
},);

export const RelationshipUpdateBody = t.Object({
  world_id: t.Optional(t.String({ format: "uuid", },),),
  relationship_type: t.Optional(t.String({ maxLength: MAX_SHORT_TOKEN_LENGTH, },),),
  standing: t.Optional(t.Number(),),
  trust: t.Optional(t.Number(),),
  familiarity: t.Optional(t.Number(),),
  metadata: t.Optional(t.Record(t.String(), t.Any(),),),
},);

export const RelationshipEventBody = t.Object({
  target_actor_id: t.String({ format: "uuid", },),
  event_type: t.String({ maxLength: MAX_SHORT_TOKEN_LENGTH, },),
  world_id: t.Optional(t.String({ format: "uuid", },),),
  standing_delta: t.Optional(t.Number(),),
  trust_delta: t.Optional(t.Number(),),
  familiarity_delta: t.Optional(t.Number(),),
  metadata: t.Optional(t.Record(t.String(), t.Any(),),),
},);

/**
 * Relationship response — the service emits a camelCase object, so the
 * declared schema mirrors the actual (untransformed) output shape.
 */
export const RelationshipResponse = t.Object({
  id: t.String(),
  actorId: t.String(),
  targetActorId: t.String(),
  worldId: t.Nullable(t.String(),),
  relationshipType: t.String(),
  standing: t.Number(),
  trust: t.Number(),
  familiarity: t.Number(),
  isBidirectional: t.Boolean(),
  metadata: t.Record(t.String(), t.Any(),),
  createdAt: t.String(),
  updatedAt: t.String(),
},);

export const ActorTargetParams = t.Object({
  actorId: t.String({ format: "uuid", },),
  targetActorId: t.String({ format: "uuid", },),
},);

/**
 * Availability upsert body — mirrors the `character_availability` columns
 * (all optional: the endpoint upserts, keeping existing values for absent keys).
 */
export const AvailabilityBody = t.Object({
  status: t.Optional(t.String({ maxLength: MAX_SHORT_TOKEN_LENGTH, },),),
  usage_policy: t.Optional(t.Nullable(t.String({ maxLength: MAX_POLICY_TEXT_LENGTH, },),),),
  activity_restrictions: t.Optional(t.Array(t.String({ maxLength: MAX_ACTIVITY_RESTRICTION_LENGTH, },),),),
  content_policy: t.Optional(t.Nullable(t.String({ maxLength: MAX_POLICY_TEXT_LENGTH, },),),),
  nsfw_policy: t.Optional(t.Nullable(t.String({ maxLength: MAX_POLICY_TEXT_LENGTH, },),),),
},);

/** Licensing columns that take no part in the cross-field constraint below. */
const LICENSING_SCALARS = {
  license_type: t.Optional(t.String({ maxLength: MAX_SHORT_TOKEN_LENGTH, },),),
  custom_license_text: t.Optional(t.Nullable(t.String({ maxLength: MAX_CUSTOM_LICENSE_TEXT_LENGTH, },),),),
  attribution: t.Optional(t.Nullable(t.String({ maxLength: MAX_POLICY_TEXT_LENGTH, },),),),
  allow_commercial: t.Optional(t.Boolean(),),
};

/**
 * Licensing upsert body — mirrors the `character_licensing` columns
 * (all optional: the endpoint upserts, keeping existing values for absent keys).
 *
 * `share_alike` is only meaningful when derivatives are allowed, so the pair is
 * declared as a union of the two legal shapes rather than two independent
 * booleans. This is the same `shareAlikeDerivatives` invariant the write guard
 * enforces (`src/characters/license-enforcement.ts`), stated at the validation
 * boundary so an explicit `allow_derivatives:false` + `share_alike:true` body is
 * rejected with a 422 instead of reaching `assertValidWrite`, where the guard's
 * `throw` would surface as a 500.
 *
 * It does NOT cover the upsert-merge case: this is a partial-update endpoint, so
 * a body carrying only `share_alike:true` is legal here and the illegal pair is
 * only formed after `composeLicenseRow` merges the persisted `allow_derivatives`.
 * That write still reaches `assertValidWrite` and throws, i.e. it surfaces as a
 * 500. Closing that needs the check to move after the compose and return a 4xx,
 * which changes the endpoint's error contract — see
 * `.plan/tickets/BUG-guardmessages-bypass-passes-through-every-unknown-status-not-just.md`
 * defect (a).
 */
export const LicensingBody = t.Union([
  // derivatives forbidden -> share_alike must not be yes
  t.Object({
    ...LICENSING_SCALARS,
    allow_derivatives: t.Optional(t.Literal(false),),
    share_alike: t.Optional(t.Literal(false),),
  },),
  // derivatives allowed (or unspecified) -> share_alike unconstrained
  t.Object({
    ...LICENSING_SCALARS,
    allow_derivatives: t.Optional(t.Literal(true),),
    share_alike: t.Optional(t.Boolean(),),
  },),
],);
