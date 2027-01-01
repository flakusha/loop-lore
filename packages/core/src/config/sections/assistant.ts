// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/assistant.ts — Assistant config section

/** Milliseconds per day — the default quota window. */
const DAY_MS = 24 * 60 * 60 * 1000;

export const ASSISTANT_QUOTA_DEFAULTS = {
  quotaWindowMs: DAY_MS,
  quotaLimitPerWindow: 200,
};

export const ASSISTANT_DEFAULTS = {
  enabled: true,
  travelPrompts: false,
  encounterTriggerChance: 0.15,
  encounterCooldownMinutes: 30,
  smartRegenGate: false,
  gmToolKeywordGate: true,
  ...ASSISTANT_QUOTA_DEFAULTS,
};

/** */
export class AssistantSection {
  enabled = ASSISTANT_DEFAULTS.enabled;
  travelPrompts = ASSISTANT_DEFAULTS.travelPrompts;
  encounterTriggerChance = ASSISTANT_DEFAULTS.encounterTriggerChance;
  encounterCooldownMinutes = ASSISTANT_DEFAULTS.encounterCooldownMinutes;
  smartRegenGate = ASSISTANT_DEFAULTS.smartRegenGate;
  gmToolKeywordGate = ASSISTANT_DEFAULTS.gmToolKeywordGate;
  quotaWindowMs = ASSISTANT_QUOTA_DEFAULTS.quotaWindowMs;
  quotaLimitPerWindow = ASSISTANT_QUOTA_DEFAULTS.quotaLimitPerWindow;

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<AssistantSection>,) {
    Object.assign(this, overrides,);
  }
}

export type AssistantConfig = AssistantSection;

export const assistantMeta = {
  type: "object" as const,
  description: "Assistant configuration",
  properties: {
    enabled: {
      type: "boolean",
      default: ASSISTANT_DEFAULTS.enabled,
      description: "Enable rule-based assistant",
    },
    travelPrompts: {
      type: "boolean",
      default: ASSISTANT_DEFAULTS.travelPrompts,
      description:
        "Bound/linked travel mode: prompt the LLM to narrate travel and suggest moving the chat to another location/chat when the narrative leaves the current one",
    },
    encounterTriggerChance: {
      type: "number",
      minimum: 0,
      maximum: 1,
      default: ASSISTANT_DEFAULTS.encounterTriggerChance,
      description:
        "Probability (0..1) that a transport arrival auto-rolls the world travel encounter table; 0 disables auto-trigger, the manual roll route is unaffected",
    },
    encounterCooldownMinutes: {
      type: "integer",
      minimum: 0,
      default: ASSISTANT_DEFAULTS.encounterCooldownMinutes,
      description: "Minimum minutes between auto-triggered travel encounters for one world",
    },
    smartRegenGate: {
      type: "boolean",
      default: ASSISTANT_DEFAULTS.smartRegenGate,
      description:
        "Smart-regen decision gate: when enabled, /regen without an explicit action resolves by message-size heuristic to a plain re-roll or an alternate style instead of showing the usage menu",
    },
    gmToolKeywordGate: {
      type: "boolean",
      default: ASSISTANT_DEFAULTS.gmToolKeywordGate,
      description:
        "Keyword pre-gate for AUX GM-tool detection: default-on; on gate error it fails open (the AUX call proceeds), and it suppresses only the AUX detection call — never the slash-command GM-tool path",
    },
    quotaWindowMs: {
      type: "integer",
      default: ASSISTANT_QUOTA_DEFAULTS.quotaWindowMs,
      description:
        "Assistant quota window length in ms: the fixed window per user over which expensive-command quota units are counted",
    },
    quotaLimitPerWindow: {
      type: "integer",
      default: ASSISTANT_QUOTA_DEFAULTS.quotaLimitPerWindow,
      description:
        "Assistant quota units available per user per window; expensive commands (rag, asset, duplicate, adapt, import, modify) deduct their cost pre-call",
    },
  },
  required: ["enabled",] as const,
};
