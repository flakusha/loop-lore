// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor route validation schemas.
 */

import { t, } from "elysia";
import { CONSTRAINTS, } from "../../characters/validator/constants";
import {
  ActorTypeSchema,
  AgentTypeSchema,
  ContentRatingSchema,
  DisplayName,
  OptionalId,
} from "./primitives";

// ── Actor routes ───────────────────────────────────────────


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Actor route validation schemas.
 */
// ── Actor routes ───────────────────────────────────────────

/**
 * Cap for actor system prompts. Mirrors the per-chat prompt override cap
 * (`chats.prompt_override`, chat.ts) and the GM system prompt cap
 * (primitives.ts): an owner must not be able to store an unbounded prompt
 * that is injected into every generation.
 */
const MAX_SYSTEM_PROMPT_LENGTH = 20_000;

/** Bounds for author-supplied alternate greetings (shared with the card validator). */
const ALTERNATE_GREETINGS_CAP = CONSTRAINTS.alternate_greetings!;
const MAX_ALTERNATE_GREETINGS = CONSTRAINTS["alternate_greetings"]?.maxItems ?? 10;
const MAX_ALTERNATE_GREETING_LENGTH = CONSTRAINTS["alternate_greetings"]?.maxItemLength ?? 5000;

export const ActorCreateBody = t.Object({
  displayName: DisplayName,
  actorType: t.Optional(ActorTypeSchema,),
  agentType: t.Optional(AgentTypeSchema,),
  contentRating: t.Optional(ContentRatingSchema,),
  description: t.Optional(t.String(),),
  systemPrompt: t.Optional(t.String({ maxLength: MAX_SYSTEM_PROMPT_LENGTH, },),),
  assetId: OptionalId,
  tags: t.Optional(t.String(),),
  personality: t.Optional(t.String(),),
  appearance: t.Optional(t.String(),),
  defaultOutfit: t.Optional(t.String(),),
  outfits: t.Optional(t.String(),),
  scenario: t.Optional(t.String(),),
  welcomeMessage: t.Optional(t.String(),),
  agentRole: t.Optional(t.String(),),
},);

export const ActorUpdateBody = t.Object({
  displayName: t.Optional(DisplayName,),
  contentRating: t.Optional(ContentRatingSchema,),
  description: t.Optional(t.String(),),
  systemPrompt: t.Optional(t.String({ maxLength: MAX_SYSTEM_PROMPT_LENGTH, },),),
  avatarAssetId: OptionalId,
  personality: t.Optional(t.String(),),
  appearance: t.Optional(t.String(),),
  defaultOutfit: t.Optional(t.String(),),
  outfits: t.Optional(t.String(),),
  welcomeMessage: t.Optional(t.String(),),
  alternateGreetings: t.Optional(
    t.Array(t.String({ maxLength: MAX_ALTERNATE_GREETING_LENGTH, },), {
      maxItems: MAX_ALTERNATE_GREETINGS,
    },),
  ),
  mesExample: t.Optional(t.String(),),
  alternateGreetings: t.Optional(
    t.Array(t.String({ maxLength: ALTERNATE_GREETINGS_CAP.maxItemLength, },), {
      maxItems: ALTERNATE_GREETINGS_CAP.maxItems,
    },),
  ),
  scenario: t.Optional(t.String(),),
  postHistoryInstructions: t.Optional(t.String(),),
  creatorNotes: t.Optional(t.String(),),
  creator: t.Optional(t.String(),),
  characterVersion: t.Optional(t.String(),),
  // Constrained JSON object — matches project convention (e.g. character-relations metadata).
  // Rejects top-level arrays/primitives while preserving freeform values.
  settings: t.Optional(t.Record(t.String(), t.Any(),),),
  // Per-actor provider/model pin (mirrors chatPin in chat.ts); null/empty
  // field clears that pin half from actors.settings.
  actorPin: t.Optional(
    t.Object({
      provider: t.Optional(t.Union([t.String({ maxLength: 128, },), t.Null(),],),),
      model: t.Optional(t.Union([t.String({ maxLength: 256, },), t.Null(),],),),
    },),
  ),
  /** Author growth toggle (epic-character-growth D1); dynamic (default) or static. */
  growthMode: t.Optional(t.Union([t.Literal("dynamic",), t.Literal("static",),],),),
  /** Opt-in LLM-assist pass (epic-character-growth D6); off by default. */
  llmAssistEnabled: t.Optional(t.Boolean(),),
  /** Avatar crop focus as percentages; clamped to 0-100 server-side (TASK-001). */
  avatarFocusX: t.Optional(t.Number(),),
  avatarFocusY: t.Optional(t.Number(),),
  /** Optimistic-concurrency version from the prior GET response. CHAR-1. */
  contentVersion: t.Optional(t.Integer({ minimum: 0, },),),
}, {
  // TASK-031: pass unknown keys through instead of silently stripping them
  // so the character/world boundary guard can reject misdirected
  // world-owned fields with 422 (the handler still writes only declared
  // fields).
  additionalProperties: true,
},);

// Actor ids are TEXT primary keys, not UUID-only: seeded templates carry
// stable ids like `tpl-detective-morgan` (src/characters/seed/identity.ts).
// A UUID format here rejected every preseeded character before the row lookup.
export const ActorIdParams = t.Object({
  actorId: t.String({ minLength: 1, },),
},);

/** Body for the admin approve/reject review decisions. `reason` is optional —
 * neither decision requires one — but bounded when present so an admin cannot
 * write an unbounded blob into the audit trail. */
export const ReviewDecisionBody = t.Object({
  reason: t.Optional(t.String({ maxLength: 1000, },),),
},);

export const ActorsQuery = t.Object({
  page: t.Optional(t.Numeric({ minimum: 1, default: 1, },),),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 200, default: 20, },),),
  type: t.Optional(ActorTypeSchema,),
},);
