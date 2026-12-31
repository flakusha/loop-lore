// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared schema + error/result types for the chat service layer.
 *
 * Colocated here so the domain function modules stay small and import the
 * types they need. Everything exported is re-exported by the service barrel.
 */
import type { ChatRenderingOverride, } from "../../db/enums-core/chat";
import type { EncryptionLevel, } from "../../db/enums-core/flags";
import type { ThinkingVisibility, } from "../../db/enums-core/users";
import type {
  ChatHistoryCarry,
  MemoryCarry,
  QuickReplyTrigger,
} from "../../validation/schemas/primitives";

/** */
export interface ServiceError {
  code: "not_found" | "forbidden" | "bad_request" | "conflict";
  message: string;
}

/** Structured error for key-mechanic mutation on an online chat (maps to 409). */
export interface KeyMechanicConflictError {
  code: "key_mechanic_conflict";
  message: string;
  details: {
    fields: string[];
    /** Chat to migrate — the route layer formats the versioned migrate URL. */
    chatId: string;
  };
}

/** */
export type UpdateChatResult = ServiceError | KeyMechanicConflictError | { ok: true };

/** */
export interface CreateChatParams {
  name: string;
  type?: string;
  mode?: string;
  createdBy: string;
  worldId?: string | null;
  currentLocationId?: string | null;
  turnStrategy?: string | null;
  participantIds?: string[];
  gmConfig?: Record<string, unknown> | null;
  renderingOverride?: ChatRenderingOverride | null;
  templateId?: string;
  /** Parent chat id — links this chat as a side-channel (C1). */
  parentChatId?: string;
  /** Discoverability state for the chat (private|public|unlisted). */
  visibility?: string;
  /** Encryption tier for message content at rest. Defaults to "none". */
  encryptionLevel?: EncryptionLevel;
  /** Seed the new chat with participant memories. */
  memoryCarry?: MemoryCarry;
  /** When memoryCarry is "selective", IDs of specific memories to carry forward. */
  memoryCarryIds?: string[];
  /** Chat purpose (e.g. "rpg", "roleplay"). Null = no specific purpose. */
  purpose?: string | null;
  /** Max turns for turn-driven chats; null = unlimited. */
  maxTurns?: number | null;
  /** Auto-advance flag (1 = auto, 0/null = manual). */
  autoAdvance?: number | null;
  /** Chat-level talkativity (1-10). */
  talkativity?: number | null;
  /** System prompt override seeded from variant defaults. */
  promptOverride?: string | null;
  /** Per-chat Author's Note override; null keeps the actor default. */
  authorNote?: string | null;
  /** Explicit `chats.created_at` (SQLite UTC text) for imports; DB default when omitted. */
  createdAt?: string;
}

/** */
export interface ChatSetupTemplate {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  mode: string | null;
  turn_strategy: string | null;
  world_id: string | null;
  gm_config: string | null;
  /** Short display tags ("rpg mode", "vn mode", "no gm", ...). JSON array column. */
  features: string[] | null;
  /** Chat visibility state seeded onto chats created from this template. */
  visibility: string | null;
}

/** */
export type TemplateMutationResult =
  | { ok: true; template: ChatSetupTemplate }
  | { ok: false; code: "conflict" | "not_found" | "bad_request"; message: string };

/** */
export interface MigrateChatParams {
  templateId: string;
  createdBy: string;
  name?: string;
  carry?: {
    participants?: boolean;
    memory?: boolean;
    history?: ChatHistoryCarry;
    /** Carry party/game state: story_turns, quest_progress, group_initiatives. */
    state?: boolean;
    /** Carry chat pins + VN choice history. */
    pins?: boolean;
    /** Carry world/npc/location state snapshots for the party's world. */
    worldState?: boolean;
    /** Carry location context: chat_sections + message section links. */
    location?: boolean;
  };
}

/** */
export type MigrateChatResult =
  | ServiceError
  | { ok: true; newChatId: string; sourceChatId: string };

/** Quick-reply trigger — single source `QuickReplyTriggerSchema` in `src/validation/schemas/primitives.ts`. */
export type { ChatHistoryCarry, MemoryCarry, QuickReplyTrigger, } from "../../validation/schemas/primitives";

/** A quick-reply button: label + slash command, optional trigger event. */
export interface QuickReplyButton {
  label: string;
  command: string;
  trigger?: QuickReplyTrigger;
}

/** */
export interface UpdateChatParams {
  name?: string;
  mode?: string;
  turnStrategy?: string | null;
  worldId?: string | null;
  isPinned?: boolean;
  isPaused?: boolean;
  freezePanel?: boolean;
  userRole?: string | null;
  gmConfig?: Record<string, unknown> | null;
  renderingOverride?: ChatRenderingOverride | null;
  thinkingVisibility?: ThinkingVisibility;
  promptOverride?: string | null;
  /** Per-chat LLM prompt template binding (null clears it). */
  promptTemplateId?: string | null;
  quickReplies?: QuickReplyButton[] | null;
  /** Chat-level output-style preset ("" / null clears the override). */
  outputStylePreset?: string | null;
  /** Per-story custom instructions ("" / null clears; max 5000 chars). */
  customInstructions?: string | null;
  /** Per-chat Author's Note ("" / null clears it, restoring the actor default). */
  authorNote?: string | null;
  /** Chat-level autonomy pacing override (TASK-autonomy-config-surface). */
  autonomyConfig?: Record<string, unknown>;
  /** Per-chat response streaming (null restores the server default). */
  streaming?: boolean | null;
  /**
   * Per-chat provider/model pin written into `gm_config` (autorouting
   * write path). A field set to null/empty clears that half of the pin
   * (Auto); an absent field leaves it unchanged. Persisting a pin is a
   * selection only — it never grants a ToS acknowledgement.
   */
  chatPin?: { provider?: string | null; model?: string | null };
}

/** */
export interface ListMessagesParams {
  chatId: string;
  page?: number;
  pageSize?: number;
  parentId?: string;
  /** Explicit spoiler-free branch scoping; omitted/false keeps legacy behavior. */
  spoilerFree?: boolean;
}

/** */
export interface RegenerateVariantParams {
  chatId: string;
  messageId: string;
  userId: string | null;
  userRole: string | null;
  /** Style hint for the downstream prompt — encoded in idempotency_key. */
  style?: string | null;
}

/** */
export type RegenerateVariantResult =
  | ServiceError
  | {
    ok: true;
    replayed: boolean;
    variantMessageId: string;
    swipeIndex: number;
    /** Style propagated to the variant row's idempotency_key (null = plain regen). */
    style: string | null;
    /** Fork position of the variant (null when the target was a root message). */
    parentId: string | null;
    /** Actor owning the variant row — the generation actorId. */
    actorId: string;
  };
