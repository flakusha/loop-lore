// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/cron.ts — Cron scheduler config section

import type { CronJobOverride, } from "../schema";

export const CRON_DEFAULTS = {
  enabled: true,
  grading: { enabled: true, },
  jobs: {},
  asyncOffload: {
    minAgeMinutes: 5,
    ttlHours: 24,
    deleteExpiredAfterHours: 48,
    maxDirBytes: 1024 * 1024 * 1024, // 1 GiB: bound spill growth without touching a normal working set
  },
};

/** */
export class CronSection {
  enabled = CRON_DEFAULTS.enabled;
  grading?: { enabled?: boolean } = { ...CRON_DEFAULTS.grading, };
  jobs: Record<string, CronJobOverride> = CRON_DEFAULTS.jobs;
  asyncOffload = CRON_DEFAULTS.asyncOffload;

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<CronSection>,) {
    Object.assign(this, overrides,);
  }
}

export type CronConfig = CronSection;

export const cronMeta = {
  type: "object" as const,
  description: "Internal scheduled tasks (Bun.cron registry)",
  properties: {
    enabled: {
      type: "boolean",
      default: CRON_DEFAULTS.enabled,
      description: "Master switch for all scheduled jobs",
    },
    grading: {
      type: "object",
      description: "Model grading cron jobs (ranking prune, news poll, reaction/completion grade, global import)",
      properties: {
        enabled: {
          type: "boolean",
          default: CRON_DEFAULTS.grading.enabled,
          description: "Master switch for model grading jobs; false skips all four",
        },
      },
    },
    jobs: {
      type: "object",
      description: "Per-job overrides keyed by job name",
      additionalProperties: {
        type: "object",
        properties: {
          enabled: { type: "boolean", description: "Enable this job", },
          schedule: { type: "string", description: "Cron expression override", },
        },
      },
    },
    asyncOffload: {
      type: "object",
      description: "Async request-result offload scan: row expiry, spill retention byte cap",
      properties: {
        minAgeMinutes: {
          type: "integer",
          minimum: 0,
          default: CRON_DEFAULTS.asyncOffload.minAgeMinutes,
          description: "Minimum age before a completed body is spilled to disk",
        },
        ttlHours: {
          type: "integer",
          minimum: 1,
          default: CRON_DEFAULTS.asyncOffload.ttlHours,
          description: "Hours before a completed/failed result row is marked expired",
        },
        deleteExpiredAfterHours: {
          type: "integer",
          minimum: 1,
          default: CRON_DEFAULTS.asyncOffload.deleteExpiredAfterHours,
          description: "Safety age after which expired rows are deleted (never fresher rows)",
        },
        maxDirBytes: {
          type: "integer",
          minimum: 0,
          default: CRON_DEFAULTS.asyncOffload.maxDirBytes,
          description: "Byte cap for the spill dir; oldest unreferenced/expired files evicted first (0 = uncapped)",
        },
      },
    },
  },
  required: ["enabled",] as const,
};
