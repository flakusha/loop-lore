// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-settings presentation subset.
 *
 * Online-safe `gmConfig` sub-keys split from `gm-config.ts` to keep it
 * under the file-size guard.
 */
import { providerTosInfo, providerTosRestriction, } from "../../../integrations/harness/provider-tos";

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

/**
 * Write the chat pin into a gmConfig blob in place: trimmed provider/model
 * when set, keys pruned when cleared (Auto back to routing). The legacy
 * modelId alias is pruned too — the backend deletes it whenever
 * chatPin.model is present (always sent by saveChatSettings) — so the blob
 * alone yields the final state regardless of backend merge order.
 * @param gmConfig - blob being built (mutated)
 * @param fields - pin fields off the settings form
 */
export function applyChatPin(
  gmConfig: Record<string, unknown>,
  fields: { chatPinProvider: string; chatPinModel: string },
): void {
  const pinProvider = fields.chatPinProvider.trim();
  const pinModel = fields.chatPinModel.trim();
  if (pinProvider) { gmConfig.provider = pinProvider; }
  else { delete gmConfig.provider; }

  if (pinModel) { gmConfig.model = pinModel; }
  else { delete gmConfig.model; }

  delete gmConfig.modelId;
}

/**
 * Whether a picked pin provider is coding-plan-restricted for
 * non-programming surfaces by flavor default. Unknown names (generation
 * instances, harness profile names) are not flagged client-side: the
 * backend `instanceRestriction` admits them unless an instance/profile
 * proof says otherwise, and the admin ack remains the dispatch gate.
 * @param provider - the picked pin provider name
 * @returns true when the pick-time ToS warning + click-through apply
 */
export function isChatPinRestricted(provider: string,): boolean {
  const name = provider.trim();
  if (!name) { return false; }
  try {
    providerTosInfo(name,);
  } catch {
    return false;
  }

  return providerTosRestriction(name,) === "coding-plan-restricted";
}

/**
 * Whether saving a restricted pin is blocked pending the click-through ack.
 * @param provider - the picked pin provider name
 * @param acknowledged - the in-session click-through state (never persisted)
 * @returns true when the save must stop until the user acknowledges
 */
export function chatPinTosBlocked(provider: string, acknowledged: boolean,): boolean {
  return isChatPinRestricted(provider,) && !acknowledged;
}
