// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat route validation schemas.
 */

import { t, } from "elysia";
import {
  ChatHistoryCarrySchema,
  ChatModeSchema,
  ChatParticipantRoleSchema,
  ChatTypeSchema,
  ChatVisibilitySchema,
  EncryptionLevelSchema,
  GmConfigSchema,
  GmGuidanceSchema,
  Id,
  MemoryCarrySchema,
  Name,
  NullableChatRenderingOverrideSchema,
  NullableId,
  OptionalId,
  OutputStylePresetSchema,
  QuickReplyTriggerSchema,
  ThinkingVisibilitySchema,
  TurnStrategySchema,
} from "./primitives";

// ── Chat routes ────────────────────────────────────────────
export const ChatCreateBody = t.Object({
  name: Name,
  type: t.Optional(ChatTypeSchema,),
  mode: t.Optional(ChatModeSchema,),
  // chat-variants-taxonomy: when a `variant` is supplied, the route validator
  // pins type/mode/purpose to the canonical triple from VARIANT_DEFAULTS.
  // Free-form `purpose` is supported for legacy/advanced callers; combined
  // with a `variant` it must agree with the table.
  purpose: t.Optional(t.String({ minLength: 1, maxLength: 128, },),),
  variant: t.Optional(t.String({ minLength: 1, maxLength: 128, },),),
  maxTurns: t.Optional(t.Nullable(t.Number(),),),
  autoAdvance: t.Optional(t.Nullable(t.Number(),),),
  talkativity: t.Optional(t.Nullable(t.Numeric({ minimum: 1, maximum: 10, },),),),
  promptOverride: t.Optional(t.Union([
    t.String({ maxLength: 20_000, },),
    t.Null(),
  ],),),
  turnStrategy: t.Optional(TurnStrategySchema,),
  participantIds: t.Optional(t.Array(t.String({ maxLength: 255, },),),),
  /** Zero-based alternate-greeting index; absent means the primary welcome message. */
  greetingIndex: t.Optional(t.Number({ minimum: 0, },),),
  worldId: OptionalId,
  currentLocationId: OptionalId,
  gmConfig: t.Optional(GmConfigSchema,),
  renderingOverride: t.Optional(NullableChatRenderingOverrideSchema,),
  visibility: t.Optional(ChatVisibilitySchema,),
  /** Encryption tier for message content at rest. Defaults to `standard` on the server (needs SERVER_ENCRYPTION_KEY). */
  encryptionLevel: t.Optional(EncryptionLevelSchema,),
  templateId: t.Optional(t.String({ minLength: 1, maxLength: 128, },),),
  // Memory carry: seed the new chat with the participant character's
  // memories (full = all, selective = only memoryCarryIds, fresh = none).
  memoryCarry: t.Optional(MemoryCarrySchema,),
  memoryCarryIds: t.Optional(t.Array(t.String({ maxLength: 255, },),),),
},);

// Quick-reply buttons: `label` is the button text (Name envelope) and
// `command` is the message sent on click (the customInstructions envelope);
// 200 is the array cap the batch/tag bodies use.
const MAX_QUICK_REPLIES = 200;
const MAX_QUICK_REPLY_LABEL = 255;
const MAX_QUICK_REPLY_COMMAND = 5000;
// Autonomy overrides are a small keyed record (the settings record envelope).
const MAX_AUTONOMY_PROPERTIES = 256;

export const ChatUpdateBody = t.Object({
  authorNote: t.Optional(t.Union([
    t.String({ maxLength: 5000, },),
    t.Null(),
  ],),),
  name: t.Optional(Name,),
  mode: t.Optional(ChatModeSchema,),
  turnStrategy: t.Optional(TurnStrategySchema,),
  worldId: OptionalId,
  isPinned: t.Optional(t.Boolean(),),
  isPaused: t.Optional(t.Boolean(),),
  freezePanel: t.Optional(t.Boolean(),),
  gmConfig: t.Optional(GmConfigSchema,),
  // Response streaming for this chat (null = server default).
  streaming: t.Optional(t.Union([t.Boolean(), t.Null(),],),),
  renderingOverride: t.Optional(NullableChatRenderingOverrideSchema,),
  thinkingVisibility: t.Optional(ThinkingVisibilitySchema,),
  promptOverride: t.Optional(t.Union([
    t.String({ maxLength: 20_000, },),
    t.Null(),
  ],),),
  // Per-chat LLM prompt template binding; null clears it (FEAT-065-LLM).
  promptTemplateId: t.Optional(t.Union([
    t.String({ minLength: 1, maxLength: 128, },),
    t.Null(),
  ],),),
  quickReplies: t.Optional(t.Union([
    t.Array(
      t.Object({
        label: t.String({ maxLength: MAX_QUICK_REPLY_LABEL, },),
        command: t.String({ maxLength: MAX_QUICK_REPLY_COMMAND, },),
        trigger: t.Optional(QuickReplyTriggerSchema,),
      },),
      { maxItems: MAX_QUICK_REPLIES, },
    ),
    t.Null(),
  ],),),
  outputStylePreset: t.Optional(OutputStylePresetSchema,),
  customInstructions: t.Optional(t.Union([
    t.String({ maxLength: 5000, },),
    t.Null(),
  ],),),
  // Chat-level autonomy pacing override (TASK-autonomy-config-surface).
  autonomyConfig: t.Optional(
    t.Record(t.String(), t.Unknown(), { maxProperties: MAX_AUTONOMY_PROPERTIES, },),
  ),
  // Per-chat provider/model pin; null/empty field clears that pin half.
  chatPin: t.Optional(
    t.Object({
      provider: t.Optional(t.Union([t.String({ maxLength: 128, },), t.Null(),],),),
      model: t.Optional(t.Union([t.String({ maxLength: 256, },), t.Null(),],),),
    },),
  ),
},);

/**
 * A chat setup template — a validated preset that seeds a chat's key mechanics
 * at creation. `mode`, `turnStrategy`, `worldId` and the GM-execution sub-keys of
 * `gmConfig` are the immutable key mechanics once the bound chat goes online;
 * presentation/VN sub-keys of `gmConfig` stay mutable.
 */
export const ChatSetupTemplateSchema = t.Object({
  id: t.String({ minLength: 1, maxLength: 255, },),
  slug: t.String({ minLength: 1, maxLength: 128, },),
  name: Name,
  description: t.Optional(t.String({ maxLength: 5000, },),),
  mode: t.Optional(ChatModeSchema,),
  turnStrategy: t.Optional(TurnStrategySchema,),
  worldId: OptionalId,
  gmConfig: t.Optional(GmConfigSchema,),
  renderingOverride: t.Optional(NullableChatRenderingOverrideSchema,),
  features: t.Optional(t.Array(t.String({ maxLength: 256, },),),),
  visibility: t.Optional(ChatVisibilitySchema,),
},);

/** Body for creating a chat setup template (admin). */
export const ChatSetupTemplateCreateBody = t.Object({
  slug: t.String({ minLength: 1, maxLength: 128, },),
  name: Name,
  description: t.Optional(t.String({ maxLength: 5000, },),),
  mode: t.Optional(ChatModeSchema,),
  turnStrategy: t.Optional(TurnStrategySchema,),
  worldId: OptionalId,
  gmConfig: t.Optional(GmConfigSchema,),
  renderingOverride: t.Optional(NullableChatRenderingOverrideSchema,),
  features: t.Optional(t.Array(t.String({ maxLength: 256, },),),),
  visibility: t.Optional(ChatVisibilitySchema,),
},);
/** Body for updating a chat setup template (admin). */
export const ChatSetupTemplateUpdateBody = t.Object({
  name: t.Optional(Name,),
  description: t.Optional(t.String({ maxLength: 5000, },),),
  mode: t.Optional(ChatModeSchema,),
  turnStrategy: t.Optional(TurnStrategySchema,),
  worldId: OptionalId,
  gmConfig: t.Optional(GmConfigSchema,),
  renderingOverride: t.Optional(NullableChatRenderingOverrideSchema,),
  features: t.Optional(t.Array(t.String({ maxLength: 256, },),),),
  visibility: t.Optional(ChatVisibilitySchema,),
},);

/** Carry options for chat migration. */
export const ChatMigrateCarrySchema = t.Object({
  participants: t.Optional(t.Boolean(),),
  memory: t.Optional(t.Boolean(),),
  /** Carry party/game state: story_turns, quest_progress, group_initiatives. */
  state: t.Optional(t.Boolean(),),
  /** Carry chat pins + VN choice history. */
  pins: t.Optional(t.Boolean(),),
  /** Carry message history: none | summary | full. */
  history: t.Optional(ChatHistoryCarrySchema,),
  /** Carry world/npc/location state snapshots for the party's world. */
  worldState: t.Optional(t.Boolean(),),
  /** Carry location context: chat_sections + message section links. */
  location: t.Optional(t.Boolean(),),
},);

/** Body for `POST /api/chats/:id/migrate` — fork to a new chat bound to a new template. */
export const ChatMigrateBody = t.Object({
  templateId: t.String({ minLength: 1, maxLength: 128, },),
  carry: t.Optional(ChatMigrateCarrySchema,),
  name: t.Optional(Name,),
},);

export const ChatIdParams = t.Object({
  id: Id,
},);

/** Query for `GET /api/v1/chats/:id/prompt-sections` — optional preview overrides. */
export const PromptSectionsQuery = t.Object({
  actorId: t.Optional(Id,),
  provider: t.Optional(t.String({ minLength: 1, maxLength: 128, },),),
  modelId: t.Optional(t.String({ minLength: 1, maxLength: 256, },),),
  /** Optional explicit story task action override (default derives from current location). */
  action: t.Optional(t.String({ minLength: 1, maxLength: 500, },),),
});

/**
 * Body for `PUT /api/chats/:id/classifier-tags` — replace the chat's active
 * classifier tag subset. Vocabulary membership is enforced by the route
 * against the curated `classifier_tag_vocabulary` system-config value.
 */
export const ClassifierTagsUpdateBody = t.Object({
  tags: t.Array(t.String({ minLength: 1, maxLength: 64, },), { maxItems: 200, },),
},);

export const ChatRenameBody = t.Object({
  name: Name,
  name_source: t.Optional(t.String({ maxLength: 128, },),),
},);

/** Turn-skip event body (TASK-turn-skip-event-and-persistence). */
export const TurnSkipBody = t.Object({
  mode: t.Union([t.Literal("hold",), t.Literal("advance",),],),
  reason: t.Optional(t.String({ maxLength: 280, },),),
  /** GM-forced override: skip ANOTHER participant's beat (authority-checked). */
  actorId: t.Optional(t.String({ maxLength: 64, },),),
},);

export const ChatAutoTranslateBody = t.Object({
  targetLang: t.Optional(t.String({ maxLength: 64, },),),
},);

/**
 * Body for `PUT /api/v1/chats/:id/gm-guidance` — runtime human-GM narrative
 * guidance. Unlike `gmConfig` on the main update route, this is NOT a key
 * mechanic and can be patched on an online chat.
 */
export const GmGuidanceUpdateBody = t.Object({
  storyMode: t.Optional(t.Boolean(),),
  gmGuidance: t.Optional(GmGuidanceSchema,),
  pov: t.Optional(
    t.Nullable(
      t.Union([
        t.Literal("first",),
        t.Literal("third",),
        t.Literal("second",),
        t.Literal("narrator",),
      ],),
    ),
  ),
  verbosity: t.Optional(
    t.Nullable(
      t.Union([
        t.Literal("terse",),
        t.Literal("balanced",),
        t.Literal("lush",),
      ],),
    ),
  ),
},);

export const ChatParticipantParams = t.Object({
  id: Id,
  actorId: Id,
},);

export const ChatParticipantUpdateBody = t.Object({
  talkativity: t.Optional(t.Numeric({ minimum: 1, maximum: 10, },),),
  initiative: t.Optional(t.Numeric(),),
  role: t.Optional(ChatParticipantRoleSchema,),
},);

export const ChatLocationUpdateBody = t.Object({
  locationId: NullableId,
},);

export const ChatPersonaUpdateBody = t.Object({
  personaId: NullableId,
},);

export const ChatImpersonateBody = t.Object({
  impersonateActorId: NullableId,
  /**
   * Assistant leg only: the AI participant that plays the character on its
   * own row. Absent or `null` keeps the user leg.
   */
  assistantActorId: t.Optional(NullableId),
},);

export const ChatMarkReadBody = t.Object({
  messageId: t.String({ minLength: 1, maxLength: 255, },),
},);

/**
 * Body for the chat batch routes (`POST /api/chats/batch/{archive,delete,export}`):
 * the selected chat ids. Chats are UUID-keyed (`Id`) and the array is capped at
 * the same 200-item envelope as the asset batch bodies, so one request cannot
 * archive/delete/export an unbounded set.
 */
export const BatchIdsBody = t.Object({
  ids: t.Array(Id, { minItems: 1, maxItems: 200, },),
},);

// ── Chat owners (epic-chat-multi-ownership) ────────────────

/** Body for `POST /api/chats/:id/owners` — grant co-ownership to an actor's owning user. */
export const ChatOwnerAddBody = t.Object({
  actorId: Id,
  reason: t.Optional(t.String({ maxLength: 500, },),),
},);

/** Params for `DELETE /api/chats/:id/owners/:userId` — `userId` names a USER; self-removal = resign. */
export const ChatOwnerParams = t.Object({
  id: Id,
  userId: Id,
},);

/** Query for `DELETE /api/chats/:id/owners/:userId` (optional removal reason). */
export const ChatOwnerRemoveQuery = t.Object({
  reason: t.Optional(t.String({ maxLength: 500, },),),
},);

// ── Chat-list filter persistence (TASK-server-side-room-filter-enforcement) ──

/**
 * Body for `PUT /api/v1/chats/filters` — the FULL chat-list filter-panel
 * snapshot, upserted as one `chat_list_filters` row per user. Closed DTO:
 * unknown keys are rejected (422) rather than silently stripped; every key
 * is required so the stored row is always a complete snapshot. `world`
 * accepts a world uuid or the client's cleared value `""`; `null` fields
 * mean "no filter on this dimension".
 */
export const ChatListFiltersBody = t.Object(
  {
    type: t.Union([t.Literal("all",), t.Literal("direct",), t.Literal("group",),],),
    status: t.Union([t.Literal("all",), t.Literal("active",), t.Literal("archived",),],),
    sort: t.Union(
      [t.Literal("recent",), t.Literal("name",), t.Literal("unread",), t.Literal("pinned-first",),],
    ),
    world: t.Union([Id, t.Literal("",), t.Null(),],),
    minMessages: t.Union([t.Integer({ minimum: 0, maximum: 1_000_000, },), t.Null(),],),
    maxMessages: t.Union([t.Integer({ minimum: 0, maximum: 1_000_000, },), t.Null(),],),
    updatedSince: t.Union([t.String({ minLength: 1, maxLength: 64, },), t.Null(),],),
  },
  { additionalProperties: false, },
);
