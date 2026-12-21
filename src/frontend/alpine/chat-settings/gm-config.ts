// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-settings GM config helpers.
 *
 * Pure read/build helpers for the chat's persisted `gm_config` blob used by
 * the chat settings modal (LLM/human/hybrid GM fields, VN display keys and
 * per-actor model overrides). Extracted so `chat-settings.ts` stays under the
 * 250L file-size guard.
 */

import type { OutputStylePov, OutputStylePreset, OutputStyleVerbosity, } from "../../../chat/output-style";
import { jsonParseOr, safeJsonStringify, } from "../json";
import type { GmConfig, } from "../types";
import { applyChatPin, } from "./gm-config-presentation";
import { clampAssistantMaxTokens, clampAssistantTemperature, readAssistantTuning, } from "./gm-config-tuning";

/** Flat view of the GM/VN settings a user can edit in the chat settings modal. */
export interface GmSettingsFields {
  assistantRole: "off" | "helper" | "gm" | "moderator";
  vnEnabled: boolean;
  vnLayout: "overlay" | "below" | "split";
  vnTypewriter: boolean;
  vnTypewriterSpeed: number;
  vnTransition: "fade" | "cut" | "dissolve" | "slide" | "wipe";
  vnAutoAdvance: boolean;
  /** Per-chat opt-in for VN branching choices and Q&A cards. */
  vnChoicesEnabled: boolean;
  imageScaling: "contain" | "cover" | "fill" | "auto";
  autoAdvanceDelay: number;
  dialogueBoxOpacity: number;
  portraitSize: number;
  splitRatio: number;
  /** Avatar-to-bubble spacing in px (0..32; default 12). */
  avatarBubbleGap: number;
  gmType: "llm" | "human" | "hybrid";
  gmHumanActorId: string;
  gmEscalationThreshold: number;
  gmModel: string;
  gmProvider: string;
  /** Per-chat generation pin provider (gm_config.provider); "" = Auto routing. */
  chatPinProvider: string;
  /** Per-chat generation pin model (gm_config.model); "" = Auto routing. */
  chatPinModel: string;
  gmTemperature: number;
  gmMaxTokens: number;
  /**
   * Optional per-chat override for the regular assistant path.
   * null/undefined = no override (generation falls back to server defaults).
   * Persisted as `gm_config.assistantTuning` — see TUNING_CHANNEL_NOTE.
   * Optional so existing modal call sites compile before they bind inputs.
   */
  assistantTemperature?: number | null;
  /** Optional per-chat max-tokens override (null/undefined = server default). */
  assistantMaxTokens?: number | null;
  responseLengthPreset: "short" | "medium" | "long" | "custom";
  responseLengthCustom: number;
  /** "" = no style directive (section stays off). */
  outputStylePreset: "" | OutputStylePreset;
  outputStyleIntensity: number;
  /** "" = no point-of-view directive. */
  outputStylePov: "" | OutputStylePov;
  /** "" = no verbosity directive. */
  outputStyleVerbosity: "" | OutputStyleVerbosity;
  /** Hidden carriage opt-in — flat TOML episode context injects when true. */
  carriageEnabled: boolean;
  /** Per-chat content language (gm_config.contentLanguage, the unified key). */
  contentLanguage?: string;
}

/**
 * Read the editable GM/VN settings out of a chat's persisted GmConfig.
 * @param config
 * @returns {GmSettingsFields}
 */
export function readGmSettings(config: GmConfig,): GmSettingsFields {
  const tuning = readAssistantTuning(config,);
  return {
    assistantRole: config.assistantRole ?? "off",
    vnEnabled: config.renderingOverride === "visual_novel" ||
      (config.renderingOverride == null && (config.visualNovel ?? false)),
    vnLayout: config.vnLayout ?? "overlay",
    vnTypewriter: config.vnTypewriter ?? true,
    vnTypewriterSpeed: config.vnTypewriterSpeed ?? 30,
    vnTransition: config.vnTransition ?? "fade",
    vnAutoAdvance: config.vnAutoAdvance ?? false,
    vnChoicesEnabled: config.vnChoicesEnabled ?? false,
    imageScaling: config.vnImageScaling ?? "auto",
    autoAdvanceDelay: config.vnAutoAdvanceDelay ?? 5,
    dialogueBoxOpacity: config.vnDialogueBoxOpacity ?? 0.75,
    portraitSize: config.vnPortraitSize ?? 35,
    splitRatio: config.vnSplitRatio ?? 40,
    avatarBubbleGap: parseAvatarBubbleGap(config.vnAvatarBubbleGap,),
    gmType: config.type ?? "llm",
    gmHumanActorId: config.humanGM?.actorId ?? "",
    gmEscalationThreshold: config.escalationThreshold ?? 0.5,
    gmModel: config.llmConfig?.model ?? "",
    gmProvider: config.llmConfig?.provider ?? "",
    chatPinProvider: config.provider ?? "",
    chatPinModel: config.model ?? "",
    gmTemperature: config.llmConfig?.temperature ?? 0.7,
    gmMaxTokens: config.llmConfig?.maxTokens ?? 2000,
    assistantTemperature: tuning.temperature,
    assistantMaxTokens: tuning.maxTokens,
    responseLengthPreset: config.responseLengthPreset ?? "medium",
    responseLengthCustom: config.responseLengthCustom ?? 1000,
    outputStylePreset: config.outputStyle?.preset ?? "",
    outputStyleIntensity: config.outputStyle?.intensity ?? 0.5,
    outputStylePov: config.outputStyle?.pov ?? "",
    outputStyleVerbosity: config.outputStyle?.verbosity ?? "",
    carriageEnabled: config.carriageEnabled ?? false,
  };
}

/**
 * Build the gm_config payload to persist, merging edited fields onto any existing config and pruning sections that no longer apply.
 * @param existing
 * @param fields
 * @param actorModels
 * @returns {Record<string, unknown>}
 */
export function buildGmConfig(
  existing: GmConfig,
  fields: GmSettingsFields,
  actorModels: Record<string, { model: string; provider: string }>,
): Record<string, unknown> {
  const gmConfig: Record<string, unknown> = {
    ...existing,
    assistantRole: fields.assistantRole,
    renderingOverride: fields.vnEnabled ? "visual_novel" : null,
    vnLayout: fields.vnLayout,
    vnTypewriter: fields.vnTypewriter,
    vnTypewriterSpeed: fields.vnTypewriterSpeed,
    vnTransition: fields.vnTransition,
    vnAutoAdvance: fields.vnAutoAdvance,
    vnChoicesEnabled: fields.vnChoicesEnabled,
    vnImageScaling: fields.imageScaling,
    vnAutoAdvanceDelay: fields.autoAdvanceDelay,
    vnDialogueBoxOpacity: fields.dialogueBoxOpacity,
    vnPortraitSize: fields.portraitSize,
    vnSplitRatio: fields.splitRatio,
    vnAvatarBubbleGap: fields.avatarBubbleGap,
    type: fields.gmType,
  };

  if (fields.gmModel.trim()) {
    gmConfig.llmConfig = {
      model: fields.gmModel.trim(),
      provider: fields.gmProvider.trim(),
      systemPrompt: "",
      temperature: fields.gmTemperature,
      maxTokens: fields.gmMaxTokens,
    };
  } else {
    delete gmConfig.llmConfig;
  }

  applyChatPin(gmConfig, fields,);

  const filteredActorModels = buildActorModels(actorModels,);
  if (Object.keys(filteredActorModels,).length > 0) {
    gmConfig.actorModels = filteredActorModels;
  } else {
    delete gmConfig.actorModels;
  }

  if (fields.gmType === "human" || fields.gmType === "hybrid") {
    gmConfig.humanGM = { actorId: fields.gmHumanActorId, notifications: true, };
  } else {
    delete gmConfig.humanGM;
  }

  if (fields.gmType === "hybrid") {
    gmConfig.escalationThreshold = fields.gmEscalationThreshold;
  } else {
    delete gmConfig.escalationThreshold;
  }

  gmConfig.responseLengthPreset = fields.responseLengthPreset;
  if (fields.responseLengthPreset === "custom") {
    gmConfig.responseLengthCustom = fields.responseLengthCustom;
  } else {
    delete gmConfig.responseLengthCustom;
  }

  if (fields.outputStylePreset || fields.outputStylePov || fields.outputStyleVerbosity) {
    gmConfig.outputStyle = {
      ...(fields.outputStylePreset && { preset: fields.outputStylePreset, }),
      intensity: fields.outputStyleIntensity,
      ...(fields.outputStylePov && { pov: fields.outputStylePov, }),
      ...(fields.outputStyleVerbosity && { verbosity: fields.outputStyleVerbosity, }),
    };
  } else {
    delete gmConfig.outputStyle;
  }

  if (fields.carriageEnabled) {
    gmConfig.carriageEnabled = true;
  } else {
    delete gmConfig.carriageEnabled;
  }

  // Unified content-language key; the update route clears the legacy
  // story_state.autoTranslateLang alias when this is written.
  if (fields.contentLanguage !== undefined) {
    gmConfig.contentLanguage = fields.contentLanguage.trim();
  }

  // Per-chat assistant tuning persists through the existing gm_config JSON
  // column (no migration). Validated at this boundary: out-of-range values
  // degrade to null and a fully-null override prunes the key entirely.
  const assistantTemperature = clampAssistantTemperature(fields.assistantTemperature,);
  const assistantMaxTokens = clampAssistantMaxTokens(fields.assistantMaxTokens,);
  if (assistantTemperature != null || assistantMaxTokens != null) {
    const tuning: Record<string, unknown> = {};
    if (assistantTemperature != null) { tuning.temperature = assistantTemperature; }
    if (assistantMaxTokens != null) { tuning.maxTokens = assistantMaxTokens; }
    gmConfig.assistantTuning = tuning;
  } else {
    delete gmConfig.assistantTuning;
  }

  return gmConfig;
}

/**
 * Drop per-actor overrides whose model is blank.
 * @param actorModels
 * @returns {Record<string, { model: string; provider: string; }>}
 */
export function buildActorModels(
  actorModels: Record<string, { model: string; provider: string }>,
): Record<string, { model: string; provider: string }> {
  const result: Record<string, { model: string; provider: string }> = {};
  for (const [actorId, m,] of Object.entries(actorModels,)) {
    if (m.model?.trim()) {
      result[actorId] = { model: m.model.trim(), provider: m.provider?.trim() ?? "", };
    }
  }

  return result;
}

/**
 * Persist the paused flag into a chat's story_state JSON (mutates the chat).
 * @param chat
 * @param chat.story_state
 * @param isPaused
 * @returns {void}
 */
export function setStoryPaused(chat: { story_state?: string }, isPaused: boolean,): void {
  if (chat.story_state) {
    const st = jsonParseOr<Record<string, unknown>>(chat.story_state, {},);
    st.isPaused = isPaused;
    const serialized = safeJsonStringify(st,);
    chat.story_state = serialized.ok ? serialized.value : chat.story_state;
  } else {
    const serialized = safeJsonStringify({ isPaused: isPaused, },);
    chat.story_state = serialized.ok ? serialized.value : "{}";
  }
}

/** Default avatar-to-bubble gap in px (matches the former --space-3 gap). */
export const DEFAULT_AVATAR_BUBBLE_GAP = 12;

/**
 * Parse and clamp the per-chat avatar-to-bubble gap.
 * @param raw - Persisted gm_config value (unknown type).
 * @returns Whole pixels in 0..32; the 12px default when missing or invalid.
 */
export function parseAvatarBubbleGap(raw: unknown,): number {
  const n = typeof raw === "number"
    ? raw
    : typeof raw === "string" && raw.trim() !== ""
    ? Number(raw,)
    : Number.NaN;

  if (!Number.isFinite(n,)) { return DEFAULT_AVATAR_BUBBLE_GAP; }
  return Math.round(Math.min(MAX_AVATAR_BUBBLE_GAP, Math.max(0, n,),),);
}

/** Upper clamp for the avatar-to-bubble gap in px. */
export const MAX_AVATAR_BUBBLE_GAP = 32;
