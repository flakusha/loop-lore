// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM configuration persisted on a chat's `gm_config` JSON blob.
 * Mirrors the backend `src/chat/types/config.ts` `GmConfig` plus the VN display
 * keys the chat settings modal persists (`chat-settings.ts`).
 */

import type { GmGuidance, GmTurnPriority, } from "../../../chat/types/config";

export type { GmGuidance, GmTurnPriority, };

/** A participant in a GM-guided story, from the user-GM's perspective. */
export interface GmParticipant {
  id: string;
  name: string;
  /** Participant kind — `gm` is the human Game Master. */
  type: "user" | "character" | "assistant" | "gm";
  /** Narrative role within the story. */
  role: "gm" | "player" | "cogm" | "moderator";
  isActive: boolean;
  /** Turn order position. */
  order: number;
}

/** */
export interface GmConfig {
  /** Single chat content-language key (FEAT-language-selection-three-level). */
  contentLanguage?: string;
  /** Assistant's role in this chat: off, helper, gm, or moderator */
  assistantRole?: "off" | "helper" | "gm" | "moderator";
  /** Visual novel mode (image-heavy, sequential panel display) — legacy boolean, superseded by `renderingOverride` (tri-state). Read by the chat-settings modal for legacy chats; new writes go through `renderingOverride`. */
  visualNovel?: boolean;
  /** Per-chat rendering override tri-state: "text" | "visual_novel" | null. */
  renderingOverride?: "text" | "visual_novel" | null;
  /** VN panel layout */
  vnLayout?: "overlay" | "below" | "split";
  /** VN typewriter effect enabled */
  vnTypewriter?: boolean;
  /** VN typewriter speed (chars per frame) */
  vnTypewriterSpeed?: number;
  /** VN scene transition style */
  vnTransition?: "fade" | "cut" | "dissolve" | "slide" | "wipe";
  /** VN auto-advance between scenes */
  vnAutoAdvance?: boolean;
  /** Per-chat opt-in for VN branching choices and Q&A cards. Default off. */
  vnChoicesEnabled?: boolean;
  /** VN image scaling — how scene backgrounds/portraits fit the scene area. */
  vnImageScaling?: "contain" | "cover" | "fill" | "auto";
  /** VN auto-advance delay in seconds. */
  vnAutoAdvanceDelay?: number;
  /** VN dialogue-box opacity (0–1, overlay layout). */
  vnDialogueBoxOpacity?: number;
  /** VN portrait size as a percentage of scene width. */
  vnPortraitSize?: number;
  /** VN portrait:text split ratio (split layout). */
  vnSplitRatio?: number;
  /** Avatar-to-bubble spacing in px (0..32; absent = 12). */
  vnAvatarBubbleGap?: number;
  /** Story-mode flag enabling the human-GM guided-story UX. */
  storyMode?: boolean;
  /**
   * Hidden carriage opt-in (epic-hidden-carriage-context): the flat TOML
   * episode-context block injects into the prompt only when true.
   * Display-state, not GM execution — mutable once a chat is online.
   */
  carriageEnabled?: boolean;
  /** Active human-GM narrative guidance (persisted, mutable at runtime). */
  gmGuidance?: GmGuidance;
  /**
   * Story-mode GM execution type. Omitted → story mode defaults to LLM.
   * Mirrors `GameMasterType` ("llm" | "human" | "hybrid").
   */
  type?: "llm" | "human" | "hybrid";
  /** Human/hybrid GM: the actor acting as the human Game Master. */
  humanGM?: { actorId: string; notifications: boolean };
  /** Hybrid GM: escalation threshold (0–1) for auto-fallback to LLM. */
  escalationThreshold?: number;
  /**
   * Story-mode GM LLM settings (model/provider/temperature/maxTokens).
   * Mirrors `GameMasterConfig.llmConfig` from `src/story/types.ts`.
   */
  llmConfig?: {
    model: string;
    provider: string;
    systemPrompt: string;
    temperature: number;
    maxTokens: number;
  };
  /**
   * Per-actor model overrides for multi-LLM story mode. Keyed by actor id.
   * Mirrors `GameMasterConfig.actorModels` from `src/story/types.ts`.
   */
  /** Per-chat generation pin (top-level gm_config.provider); absent/empty = Auto routing. */
  provider?: string | null;
  /** Per-chat pinned generation model id (top-level gm_config.model); absent/empty = Auto. */
  model?: string | null;
  actorModels?: Record<string, { model: string; provider: string }>;
  /** Response length preset: short, medium, long, or custom. */
  responseLengthPreset?: "short" | "medium" | "long" | "custom";
  /** Custom token count when preset is "custom" (50–2000). */
  responseLengthCustom?: number;
  /** Output styling (genre/register/tone) resolved into the prompt context. */
  outputStyle?: {
    preset?:
      | "neutral"
      | "high_fantasy"
      | "sci_fi"
      | "modern"
      | "noir"
      | "cyberpunk"
      | "pulp"
      | "literary"
      | "horror"
      | "western";
    customInstruction?: string;
    intensity?: number;
    pov?: "first" | "third" | "second" | "narrator";
    verbosity?: "terse" | "balanced" | "lush";
  } | null;
}
