// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { GmConfig, } from "../types";

/** One ToS use-class verdict for the current pin (server truth). */
export interface ChatPinUseVerdict {
  use: string;
  verdict: string;
  acknowledged: boolean;
  ackRequired?: boolean;
  noticeKey?: string | null;
}

/**
 * GM story-mode configuration: LLM/actor model overrides and escalation.
 * Persisted to `gm_config`, same store as the VN block in ./vn-settings.ts.
 */
export interface ChatCoreGmSettingsState {
  _assistantRole: "off" | "helper" | "gm" | "moderator";
  _gmType: "llm" | "human" | "hybrid";
  _gmHumanActorId: string;
  _gmEscalationThreshold: number;
  // GM LLM settings + per-actor overrides (multi-LLM story mode) — persisted to gm_config.
  _gmModel: string;
  _gmProvider: string;
  // Per-chat generation pin (gm_config.provider/model); "" = Auto routing.
  _chatPinProvider: string;
  _chatPinModel: string;
  /** In-session ToS click-through for a restricted pin; never persisted. */
  _chatPinTosAck: boolean;
  /** Per-use ToS row for the current pin name (server truth, when fetched). */
  _chatPinServerUses: ChatPinUseVerdict[] | null;
  /** Server restriction verdict for the current pin name (null = none fetched). */
  _chatPinServerRestriction: string | null;
  _gmTemperature: number;
  _gmMaxTokens: number;
  _assistantTemperature: number | null;
  _assistantMaxTokens: number | null;
  _actorModels: Record<string, { model: string; provider: string }>;
  readonly _actorModelRows: { actor_id: string; label: string; slot: { model: string; provider: string } }[];
  loadActorModels: (config: GmConfig,) => void;
}
