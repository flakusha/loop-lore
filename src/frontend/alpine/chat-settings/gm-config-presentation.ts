// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-settings presentation subset.
 *
 * Online-safe `gmConfig` sub-keys split from `gm-config.ts` to keep it
 * under the file-size guard.
 */
export const GM_CONFIG_PRESENTATION_KEYS = [
  "renderingOverride",
  "visualNovel",
  "vnLayout",
  "vnTypewriter",
  "vnTypewriterSpeed",
  "vnTransition",
  "vnAutoAdvance",
  "vnChoicesEnabled",
  "vnImageScaling",
  "vnAutoAdvanceDelay",
  "vnDialogueBoxOpacity",
  "vnPortraitSize",
  "vnSplitRatio",
  "responseLengthPreset",
  "responseLengthCustom",
  "outputStyle",
  "carriageEnabled",
  // Chat-level behavior the backend permits online (mirrors access.ts).
  "assistantTuning",
  "contentLanguage",
  // Per-chat pin keys (mirrors access.ts); values ride the separate chatPin
  // PUT field, cleared with nulls back to Auto.
  "provider",
  "model",
  "modelId",
] as const;

/**
 * Subset a full `gmConfig` blob to only the presentation keys, safe to send on
 * an online chat (the backend 409s on any other key). Keeps the backend
 * authoritative while the online path forwards only mutable display state.
 * @param gmConfig
 * @returns {Record<string, unknown>}
 */
export function presentationGmConfig(
  gmConfig: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of GM_CONFIG_PRESENTATION_KEYS) {
    if (gmConfig[key] !== undefined) { out[key] = gmConfig[key]; }
  }

  return out;
}

/**
 * Chat-pin payload for the PUT /api/chats/:id update. Nulls clear the pin
 * back to Auto routing (the backend deletes the gm_config keys).
 * @param fields
 * @returns {provider: string | null, model: string | null}
 */
export function buildChatPin(
  fields: { chatPinProvider: string; chatPinModel: string },
): { provider: string | null; model: string | null } {
  return {
    provider: fields.chatPinProvider.trim() || null,
    model: fields.chatPinModel.trim() || null,
  };
}
