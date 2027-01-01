// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/harness/defaults.ts — external-harness config defaults

import type { HarnessConfig, } from "../../schema/harness";

/** Hard ceiling for transcript file reads (16 MiB). */
export const HARNESS_TRANSCRIPT_MAX_BYTES_CEILING = 16 * 1024 * 1024;

/** Hard ceiling for queue maxConcurrent to prevent accidental local overload. */
export const HARNESS_QUEUE_MAX_CONCURRENT_CEILING = 32;

/** Default bounded retry budget for rate-limit-classified harness queue failures. */
export const HARNESS_QUEUE_RATE_LIMIT_DEFAULTS = {
  urgent: {
    enabled: true,
    maxAttempts: 3,
    baseDelayMs: 500,
    maxDelayMs: 5_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 15_000,
  },
  normal: {
    enabled: true,
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 30_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 120_000,
  },
  background: {
    enabled: true,
    maxAttempts: 4,
    baseDelayMs: 2_000,
    maxDelayMs: 120_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 600_000,
  },
} as const;

/** Defaults: harness integration is opt-in and empty; the repo-access tier is off. */
export const HARNESS_DEFAULTS: HarnessConfig = {
  acp: {
    enabled: false,
    profiles: [],
  },
  repoAccess: { enabled: false, },
  transcripts: {
    enabled: false,
    maxBytes: 1024 * 1024,
    maxTurns: 200,
    redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
    sources: [],
  },
  queue: {
    maxConcurrent: 2,
    rateLimit: structuredClone(HARNESS_QUEUE_RATE_LIMIT_DEFAULTS,),
  },
};

/** Default breaker threshold when a profile omits `health`. */
export const HARNESS_DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

/** Default open-breaker cooldown when a profile omits `health`. */
export const HARNESS_DEFAULT_COOLDOWN_MS = 300_000;
