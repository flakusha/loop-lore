// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/assets.ts — Assets config section

import { DATA_DIR, } from "../constants";

export const ASSETS_DEFAULTS = {
  enabled: true,
  uploadDir: `${DATA_DIR}/uploads`,
  maxFileSize: 10_485_760,
  compression: true,
  perceptualHash: false,
  downloadNaming: "raw",
  signedUrlSecret: "",
  signedUrlExpirySeconds: 900,
  lifecycle: {
    orphanGraceDays: 7,
    quotaBytes: 10 * 1024 * 1024 * 1024, // 10 GiB conservative cap
    evictionMaxPerRun: 100,
    dryRun: true, // report first; an operator opts into deletion explicitly
  },
};

/** */
export class AssetsSection {
  enabled = ASSETS_DEFAULTS.enabled;
  uploadDir = ASSETS_DEFAULTS.uploadDir;
  maxFileSize = ASSETS_DEFAULTS.maxFileSize;
  compression = ASSETS_DEFAULTS.compression;
  perceptualHash = ASSETS_DEFAULTS.perceptualHash;
  downloadNaming: string = ASSETS_DEFAULTS.downloadNaming;
  signedUrlSecret? = ASSETS_DEFAULTS.signedUrlSecret;
  signedUrlExpirySeconds? = ASSETS_DEFAULTS.signedUrlExpirySeconds;
  lifecycle = ASSETS_DEFAULTS.lifecycle;

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<AssetsSection>,) {
    Object.assign(this, overrides,);
  }
}

export type AssetsConfig = AssetsSection;

export const assetsMeta = {
  type: "object" as const,
  description: "Asset storage configuration",
  properties: {
    enabled: { type: "boolean", default: ASSETS_DEFAULTS.enabled, description: "Enable asset uploads", },
    uploadDir: {
      type: "string",
      default: ASSETS_DEFAULTS.uploadDir,
      description: "Directory for uploaded assets",
    },
    maxFileSize: {
      type: "integer",
      minimum: 0,
      default: ASSETS_DEFAULTS.maxFileSize,
      description: "Max upload size in bytes (default 10 MB)",
    },
    compression: {
      type: "boolean",
      default: ASSETS_DEFAULTS.compression,
      description: "Compress uploaded assets",
    },
    perceptualHash: {
      type: "boolean",
      default: ASSETS_DEFAULTS.perceptualHash,
      description:
        "Compute an opt-in dHash for image assets. A similarity signal only: never used for dedup or row collapsing",
    },
    downloadNaming: {
      type: "string",
      enum: ["raw", "datetime", "hash", "datetime-hash",],
      default: ASSETS_DEFAULTS.downloadNaming,
      description:
        "Download filename scheme (user asset_user_preferences.download_naming overrides it): raw app-storage name, datetime and/or content-hash prefix",
    },
    signedUrlSecret: {
      type: "string",
      default: ASSETS_DEFAULTS.signedUrlSecret,
      description:
        "HMAC-SHA256 secret for signed asset URLs. Env-only: ASSETS_SIGNED_URL_SECRET. Falls back to auth.jwtSecret.",
    },
    signedUrlExpirySeconds: {
      type: "integer",
      minimum: 1,
      default: ASSETS_DEFAULTS.signedUrlExpirySeconds,
      description: "Signed-URL lifetime in seconds (default: 900 = 15 min)",
    },
    lifecycle: {
      type: "object",
      description: "Asset retention: archive-aware orphan prune and bounded quota eviction",
      properties: {
        orphanGraceDays: {
          type: "integer",
          minimum: 0,
          default: ASSETS_DEFAULTS.lifecycle.orphanGraceDays,
          description: "Age before an unreferenced asset is prunable",
        },
        quotaBytes: {
          type: "integer",
          minimum: 0,
          default: ASSETS_DEFAULTS.lifecycle.quotaBytes,
          description: "Asset storage byte cap; oldest eligible assets evicted above it (0 = uncapped)",
        },
        evictionMaxPerRun: {
          type: "integer",
          minimum: 1,
          default: ASSETS_DEFAULTS.lifecycle.evictionMaxPerRun,
          description: "Upper bound on assets evicted by one sweep",
        },
        dryRun: {
          type: "boolean",
          default: ASSETS_DEFAULTS.lifecycle.dryRun,
          description: "Default for quota eviction requests that omit dryRun: report candidates without deleting",
        },
      },
    },
  },
  required: ["enabled", "uploadDir", "maxFileSize", "compression", "perceptualHash",] as const,
};
