// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/nsfw.ts — NSFW config section

export const NSFW_DEFAULTS = {
  allowNsfw: true,
  consentRequired: true,
  piiSecret: "",
  reporterHashSecret: "",
  useLlmClassifier: true,
};

/** */
export class NsfwSection {
  allowNsfw = NSFW_DEFAULTS.allowNsfw;
  /** @deprecated Ignored. The age threshold is `ageGate.minimumAge`. Kept
   * only so existing config files and fixtures still parse. */
  nsfwMinAge?: number;
  consentRequired = NSFW_DEFAULTS.consentRequired;
  piiSecret? = NSFW_DEFAULTS.piiSecret;
  reporterHashSecret? = NSFW_DEFAULTS.reporterHashSecret;
  useLlmClassifier = NSFW_DEFAULTS.useLlmClassifier;

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<NsfwSection>,) {
    Object.assign(this, overrides,);
  }
}

export type NsfwConfig = NsfwSection;

export const nsfwMeta = {
  type: "object" as const,
  description: "NSFW configuration",
  properties: {
    allowNsfw: { type: "boolean", default: NSFW_DEFAULTS.allowNsfw, description: "Allow NSFW content", },
    consentRequired: {
      type: "boolean",
      default: NSFW_DEFAULTS.consentRequired,
      description: "Require consent before NSFW encounters",
    },
    piiSecret: {
      type: "string",
      default: NSFW_DEFAULTS.piiSecret,
      description: "HMAC secret for NSFW PII pseudonymization. Env-only: NSFW_PII_SECRET. Required in production.",
    },
    reporterHashSecret: {
      type: "string",
      default: NSFW_DEFAULTS.reporterHashSecret,
      description:
        "HMAC secret for moderation reporter-hash projection. Env-only: NSFW_FLAG_REPORTER_HASH_SECRET. Falls back to nsfw.piiSecret when unset.",
    },
    useLlmClassifier: {
      type: "boolean",
      default: NSFW_DEFAULTS.useLlmClassifier,
      description: "Augment NSFW keyword detection with an LLM content rating classifier",
    },
  },
  required: ["allowNsfw",] as const,
};
