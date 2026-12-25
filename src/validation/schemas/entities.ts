// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Entity route validation schemas (actor-items, memories, lore, notes).
 */

import { t, } from "elysia";
import type { Static, } from "@sinclair/typebox";
import { Name, } from "./primitives";

// ── Entity routes (actor-items, memories, lore, notes) ─────

/** Entity audience scope — mirrors `MemoryScope` in `src/memory/types.ts`. */
export const EntityScopeSchema = t.UnionEnum(["character", "assistant", "world", "harness",],);
export type EntityScope = Static<typeof EntityScopeSchema>;

/** Memory extraction review workflow state (default-free union — see above). */
export const EntityReviewStatusSchema = t.Union([
  t.Literal("pending",),
  t.Literal("committed",),
  t.Literal("rejected",),
],);

/**
 * Default-free scope schema for updates. `t.UnionEnum` bakes `default` into
 * the compiled schema (first member), so an update body that omits `scope`
 * would be force-set to "character" by Elysia's parse and silently reset
 * assistant/world memories. A plain literal union has no default.
 */
export const EntityScopeUpdateSchema = t.Union([
  t.Literal("character",),
  t.Literal("assistant",),
  t.Literal("world",),
  t.Literal("harness",),
],);

/**
 * Journal keyphrase trigger phrases (TASK-KEYPHRASE-RECALL). Ticket cap is 8
 * per entry; the string cap keeps one phrase from bloating the prompt. Shared
 * by create AND update — a cap that drifts between them reopens the hole on
 * whichever path lost it.
 */
const Keywords = t.Array(t.String({ maxLength: 120, },), { maxItems: 8, },);

/**
 * Lore-entry 084 fields (epic-lore-knowledge), shared by create AND update.
 * `revealCondition` accepts an already-serialized JSON string or a plain
 * object — both normalize to the stored `reveal_condition` text via the
 * route's value transform, and invalid JSON is rejected by the write guard.
 * `rarity` is the canonical ItemRarity scale; unknown tiers fall back to
 * 'common' at the route layer. `timelineId` is a nullable timeline slug.
 */
const RevealConditionBody = t.Union([
  t.String(),
  t.Record(t.String(), t.Any(),),
],);

/**
 * Entity write bodies. `additionalProperties: true` is load-bearing: Elysia
 * STRIPS every property a `t.Object` does not enumerate, and every entity
 * family maps columns this shared schema never listed (note `title`/`category`,
 * item `quantity`/`weight`, lore `secondaryKeys`/`priority`, …) — so those
 * writes were discarded and the route still answered 200. Extra keys are
 * harmless: `buildCreateValues` / `buildUpdateValues` only ever write columns
 * named in the family's `fieldMappings`.
 */
export const EntityCreateBody = t.Object({
  entityId: t.Optional(t.String({ minLength: 1, maxLength: 36, },),),
  type: t.Optional(t.String({ minLength: 1, maxLength: 64, },),),
  name: t.Optional(Name,),
  title: t.Optional(t.String({ maxLength: 255, },),),
  content: t.Optional(t.String(),),
  // Constrained JSON object — matches project convention.
  data: t.Optional(t.Record(t.String(), t.Any(),),),
  pinned: t.Optional(t.Boolean(),),
  reviewStatus: t.Optional(EntityReviewStatusSchema,),
  scope: t.Optional(EntityScopeSchema,),
  keywords: t.Optional(Keywords,),
  keys: t.Optional(t.Array(t.String({ maxLength: 100, },), { maxItems: 5, },),),
  revealCondition: t.Optional(RevealConditionBody,),
  timelineId: t.Optional(t.String(),),
  rarity: t.Optional(t.String(),),
}, { additionalProperties: true },);

export const EntityUpdateBody = t.Object({
  name: t.Optional(Name,),
  content: t.Optional(t.String(),),
  type: t.Optional(t.String(),),
  data: t.Optional(t.Record(t.String(), t.Any(),),),
  pinned: t.Optional(t.Boolean(),),
  reviewStatus: t.Optional(EntityReviewStatusSchema,),
  keywords: t.Optional(Keywords,),
  keys: t.Optional(t.Array(t.String({ maxLength: 100, },), { maxItems: 5, },),),
  revealCondition: t.Optional(RevealConditionBody,),
  timelineId: t.Optional(t.String(),),
  rarity: t.Optional(t.String(),),
}, { additionalProperties: true },);
