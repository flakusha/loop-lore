// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-settings presentation subset.
 *
 * Online-safe `gmConfig` sub-keys split from `gm-config.ts` to keep it
 * under the file-size guard.
 */
import { providerTosInfo, providerTosRestriction, } from "../../../integrations/harness/provider-tos";
import type { ChatPinUseVerdict, } from "../chat-types/gm-settings";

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
 * non-programming surfaces. Server truth wins when present: the
 * authenticated restriction endpoint resolves the same
 * `instanceRestriction` proof the pool uses (flavor, harness profile
 * authMode, generation instance), so profile-named pins warn too.
 * Without a server verdict the client flavor matrix is the fallback:
 * unknown names are not flagged, mirroring the backend admitting
 * unclassifiable endpoint names.
 * @param provider - the picked pin provider name
 * @param serverRestriction - server verdict for this exact name, when fetched
 * @returns true when the pick-time ToS warning + click-through apply
 */
export function isChatPinRestricted(
  provider: string,
  serverRestriction?: string | null,
  serverUses?: readonly ChatPinUseVerdict[] | null,
): boolean {
  const rows = relevantChatPinUses(serverUses,);
  if (rows.length > 0) {
    return rows.some((row,) => row.verdict === "denied" || (row.verdict === "unknown" && !row.acknowledged));
  }

  if (serverRestriction !== undefined && serverRestriction !== null) {
    return serverRestriction === "coding-plan-restricted";
  }

  const name = provider.trim();
  if (!name) { return false; }
  try {
    providerTosInfo(name,);
  } catch {
    return false;
  }

  return providerTosRestriction(name,) === "coding-plan-restricted";
}

/** Use classes a chat/actor pin can drive; a pin verdict only matters for these. */
export const CHAT_PIN_REQUIRED_USES = ["chat", "roleplay", "assistant", "agentic-tool-use",] as const;

/**
 * Server per-use rows narrowed to the uses a chat pin serves.
 * @param serverUses - rows from the restriction endpoint, when fetched
 * @returns the relevant rows (empty when nothing was fetched)
 */
export function relevantChatPinUses(
  serverUses?: readonly ChatPinUseVerdict[] | null,
): ChatPinUseVerdict[] {
  if (!serverUses) { return []; }
  return serverUses.filter((row,) => (CHAT_PIN_REQUIRED_USES as readonly string[]).includes(row.use,));
}

/**
 * Why a pin cannot be saved, from the per-use rows: a denied use is never
 * admissible, an unacknowledged `unknown` use needs the click-through.
 * @param serverUses - rows from the restriction endpoint
 * @returns the blocking rows, denied first
 */
export function chatPinBlockingUses(
  serverUses?: readonly ChatPinUseVerdict[] | null,
): ChatPinUseVerdict[] {
  const rows = relevantChatPinUses(serverUses,);
  return [
    ...rows.filter((row,) => row.verdict === "denied"),
    ...rows.filter((row,) => row.verdict === "unknown" && !row.acknowledged),
  ];
}

/**
 * Whether saving a restricted pin is blocked pending the click-through ack.
 * @param provider - the picked pin provider name
 * @param acknowledged - the in-session click-through state (never persisted)
 * @returns true when the save must stop until the user acknowledges
 */
/**
 * Whether the ⓘ ToS notice bubble shows for a chat pin pick: same
 * restriction verdict as the warning (server truth, else flavor matrix),
 * independent of the click-through ack state.
 * @param provider - the picked pin provider name
 * @param serverRestriction - server verdict for this exact name, when fetched
 * @returns true when the notice bubble is visible
 */
export function isChatPinTosNoticeVisible(
  provider: string,
  serverRestriction?: string | null,
  serverUses?: readonly ChatPinUseVerdict[] | null,
): boolean {
  const rows = relevantChatPinUses(serverUses,);
  if (rows.length > 0) { return rows.some((row,) => row.verdict !== "allowed"); }
  return isChatPinRestricted(provider, serverRestriction,);
}

/**
 * Strict-select save gate: a denied use always blocks; an unacknowledged
 * `unknown` use blocks until either the stored admin ack or the in-session
 * click-through covers it.
 * @param provider - picked pin provider
 * @param acknowledged - in-session click-through state
 * @param serverRestriction - legacy server restriction, when fetched
 * @param serverUses - per-use server rows, when fetched
 * @returns true when the save must stop
 */
export function chatPinTosBlocked(
  provider: string,
  acknowledged: boolean,
  serverRestriction?: string | null,
  serverUses?: readonly ChatPinUseVerdict[] | null,
): boolean {
  const rows = relevantChatPinUses(serverUses,);
  if (rows.length > 0) {
    return rows.some((row,) => row.verdict === "denied") ||
      rows.some((row,) => row.verdict === "unknown" && !row.acknowledged && !acknowledged);
  }

  return isChatPinRestricted(provider, serverRestriction,) && !acknowledged;
}
