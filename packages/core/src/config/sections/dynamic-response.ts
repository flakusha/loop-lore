// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/dynamic-response.ts — Dynamic response config section

import { ResponseCompression, } from "../../../../../src/db/enums";

export const DYNAMIC_RESPONSE_DEFAULTS = {
  enabled: true,
  minify: true,
  validate: true,
  compress: true,
  compressAlgorithm: "auto" as const,
  compressThreshold: 512,
  /** Upper bound (bytes) on a body this policy may buffer/compress. */
  maxBytes: 8 * 1024 * 1024,
};

/** */
export class DynamicResponseSection {
  enabled = DYNAMIC_RESPONSE_DEFAULTS.enabled;
  minify = DYNAMIC_RESPONSE_DEFAULTS.minify;
  validate = DYNAMIC_RESPONSE_DEFAULTS.validate;
  compress = DYNAMIC_RESPONSE_DEFAULTS.compress;
  compressAlgorithm: ResponseCompression = DYNAMIC_RESPONSE_DEFAULTS.compressAlgorithm;
  compressThreshold = DYNAMIC_RESPONSE_DEFAULTS.compressThreshold;
  maxBytes = DYNAMIC_RESPONSE_DEFAULTS.maxBytes;

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<DynamicResponseSection>,) {
    Object.assign(this, overrides,);
  }
}

export type DynamicResponseConfig = DynamicResponseSection;

export const dynamicResponseMeta = {
  type: "object" as const,
  description: "Dynamic-response optimization (minify / validate / compress runtime HTML/CSS/JS/JSON)",
  properties: {
    enabled: { type: "boolean", default: DYNAMIC_RESPONSE_DEFAULTS.enabled, description: "Master toggle", },
    minify: {
      type: "boolean",
      default: DYNAMIC_RESPONSE_DEFAULTS.minify,
      description: "Strip whitespace + comments from text bodies",
    },
    validate: {
      type: "boolean",
      default: DYNAMIC_RESPONSE_DEFAULTS.validate,
      description: "Validate html/css/js parse; skip minify + log on failure",
    },
    compress: {
      type: "boolean",
      default: DYNAMIC_RESPONSE_DEFAULTS.compress,
      description: "Apply Content-Encoding based on Accept-Encoding",
    },
    compressAlgorithm: {
      type: "string",
      enum: ["br", "gzip", "auto",],
      default: DYNAMIC_RESPONSE_DEFAULTS.compressAlgorithm,
      description: "Preferred algorithm; auto prefers br when advertised",
    },
    compressThreshold: {
      type: "number",
      default: DYNAMIC_RESPONSE_DEFAULTS.compressThreshold,
      description: "Minimum body size (bytes) before compression",
    },
    maxBytes: {
      type: "number",
      default: DYNAMIC_RESPONSE_DEFAULTS.maxBytes,
      description: "Maximum body size (bytes) this policy buffers; larger responses are served unmodified",
    },
  },
  required: [
    "enabled",
    "minify",
    "validate",
    "compress",
    "compressAlgorithm",
    "compressThreshold",
    "maxBytes",
  ] as const,
};
