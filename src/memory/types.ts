// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory system types.
 *
 * Memory scopes: character (per-actor), assistant (per-user), world (per-world),
 * party (party lineage), timeline, harness (harness session).
 * Each memory has content, type, confidence, importance, and optional metadata.
 */

import type { Config, } from "../config/schema";
import type { ExtractionKind, MemoryType, } from "../db/enums-story";
import type { NSFWContentRating, } from "../schemas";

/**
 * Memory scope determines ownership and injection target.
 *
 * - `character`: per-actor — owner always sees it; non-owners only when public.
 * - `assistant`: per-user assistant facts — visible in any context.
 * - `world`: per-world — visible in every chat of the same world.
 * - `party`: party-shared — visible only in chats of the party lineage the
 *   memory was formed in (its source chat + that chat's ancestor chain via
 *   `chats.parent_chat_id`, i.e. party-split branches); never leaks into
 *   unrelated chats.
 * - `timeline`: timeline-shared — visible in every chat of the memory's
 *   timeline (`actor_memories.timeline_id`); never crosses timelines.
 * - `harness`: harness-scoped — visible only in the same harness session/
 *   instance. Denied by provisioning until a harness-session identifier is
 *   threaded into `ProvisionContext` (S17).
 */
export type MemoryScope =
  | "character"
  | "assistant"
  | "world"
  | "party"
  | "timeline"
  | "harness";

/** Memory privacy level — controls who can see this memory. */
export type MemoryPrivacy = "public" | "shared" | "private" | "secret";

/** Emotion a memory can carry (TASK-memory-emotion-impact). `neutral` never
 * persists — sanitizeEmotionImpact normalizes it away. */
export type EmotionImpact =
  | "happy"
  | "sad"
  | "angry"
  | "afraid"
  | "disgusted"
  | "surprised"
  | "grudge"
  | "grateful"
  | "traumatized"
  | "nostalgic"
  | "embarrassed";

/** Structured emotion impact of an episodic memory — what the character
 * felt, how strongly, for how long (TASK-memory-emotion-impact). Stored
 * JSON-encoded in `actor_memories.emotion_impact`. */
export interface MemoryEmotionImpact {
  emotion: EmotionImpact;
  /** 0–100: how strong the emotion. */
  intensity: number;
  /** Who/what the emotion is directed at (character ID, event, location). */
  target?: string;
  /** How long it affects behavior. */
  duration: "momentary" | "lasting" | "permanent";
  /** How fast intensity decays (per game-day); 0 = permanent. */
  decayRate?: number;
  /** Whether this memory triggers coping mechanisms when retrieved. */
  triggersCoping?: boolean;
}

/**
 * Extended injection privacy levels.
 * Maps to base MemoryPrivacy for provision pipeline compatibility.
 */
export type { InjectionPrivacyLevel, } from "./injection/types";

/** A single memory entry stored in the database. */
export interface MemoryEntry {
  id: string;
  actorId?: string;
  userId?: string;
  worldId?: string;
  content: string;
  memoryType: MemoryType;
  confidence: number;
  importance: number;
  keywords: string[];
  sourceChatId?: string;
  sourceMessageId?: string;
  /** Full chain of source message IDs bound at extraction (plural; backfilled from legacy single). */
  sourceMessageIds?: string[];
  /** Chat IDs the source chain spans (carry-forward / side chats feeding main). */
  sourceChatIds?: string[];
  /** Timeline the memory is bound to (timeline slug). Undefined/null =
   * timeline-agnostic — visible in every timeline (the explicit
   * cross-timeline sharing exception, epic-memory-propagation). */
  timelineId?: string;
  /** World-state snapshot version the memory was formed at; legacy rows
   * default to 0 and stay visible at every viewer version. */
  worldVersion?: number;
  /** Replay/swipe branch that formed the memory; undefined = branch-agnostic
   * and visible from every branch. */
  branchId?: string;
  /** How the memory was formed (single_response | burst | compaction | manual | carry_forward). */
  extractionKind?: ExtractionKind;
  /** Game-time bounds of the source span (timescape-aware decay, future use). */
  contextWindowStart?: string;
  /** Game-time bounds of the source span (timescape-aware decay, future use). */
  contextWindowEnd?: string;
  pinned: boolean;
  scope: MemoryScope;
  /** Privacy level — controls visibility in group chats and to other characters. */
  privacy: MemoryPrivacy;
  /** Shareability config — JSON-encoded, controls who this memory can be revealed to. */
  shareability: string | null;
  /** NSFW rating of the chat this memory was formed in (stamped at extraction
   * into the existing `actor_memories.context` JSON - no migration). Undefined
   * for legacy rows, which stay injectable everywhere. */
  sourceNsfwRating?: NSFWContentRating;
  /** Whether that source chat had NSFW enabled at extraction time. */
  sourceNsfwEnabled?: boolean;
  /** Structured emotion charge carried by this memory (TASK-memory-emotion-impact);
   * mirrors the JSON `actor_memories.emotion_impact` column. Undefined = none. */
  emotionImpact?: MemoryEmotionImpact;
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Result from LLM memory extraction. */
export interface ExtractedMemory {
  content: string;
  memoryType: MemoryType;
  confidence: number;
  importance: number;
  keywords: string[];
  /** Validated emotion charge from the extraction response; absent = none. */
  emotionImpact?: MemoryEmotionImpact;
}

/** Options for memory extraction after a generation. */
export interface ExtractionOpts {
  actorId: string;
  chatId: string;
  messageId: string;
  /** The AI-generated response content to extract memories from. */
  aiContent: string;
  /** The user message that triggered the generation. */
  userContent?: string;
  /** Full chain of source message IDs to bind (defaults to [messageId]). */
  sourceMessageIds?: string[];
  /** Chat IDs the source chain spans (defaults to [chatId]). */
  sourceChatIds?: string[];
  /** How the memory was formed (defaults to "single_response"). */
  extractionKind?: ExtractionKind;
  /** Force the review workflow: "review" stores pending, "auto" commits. Unset resolves from the user's detailLevel setting. */
  reviewMode?: "review" | "auto";
  /** App config — used to resolve the auxiliary model role for extraction. */
  config: Config;
  /** User ID for BYO apiKey resolution on the auxiliary call. */
  userId?: string;
}

/** Token budget configuration for memories in a prompt. */
export interface MemoryBudgetConfig {
  /** Max tokens allocated for memories (default: 1024). */
  maxTokens: number;
  /** Drop memories below this confidence when over budget. */
  minConfidence: number;
  /** Never drop pinned memories. */
  respectPins: boolean;
}

/** Options for selecting memories to carry forward to a new chat. */
export interface MemorySelectionOpts {
  db: import("kysely").Kysely<import("../db/schema").DB>;
  actorId: string;
  /** If true, include all memories. If false, use selective list. */
  includeAll: boolean;
  /** Specific memory IDs to include (when includeAll is false). */
  memoryIds?: string[];
}

/** Auto-purge configuration. */
export interface PurgeConfig {
  /** Mark memories stale after N chats without reference. */
  staleAfterChats: number;
  /** Actually delete stale memories (vs just hiding them). */
  hardDelete: boolean;
  /** Minimum confidence to survive purge. */
  minConfidence: number;
  /** Minimum strength to survive purge (strength decays over time). */
  minStrength: number;
}
