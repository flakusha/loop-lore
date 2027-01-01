// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/harness/validate-queue.ts — harness queue config validation

import type { HarnessQueueConfig, HarnessQueueRateLimitPolicy, } from "../../schema/harness";
import { HARNESS_QUEUE_MAX_CONCURRENT_CEILING, } from "./defaults.js";

/**
 * Validate `harness.queue` after defaults are applied.
 * Missing queue config means "use defaults" (maxConcurrent 2, rate-limit enabled
 * for rate-limit-class failures only). Validation is intentionally strict so a
 * bad retry budget cannot spin the queue.
 * @param queue - the queue sub-config to check
 * @throws {Error} If the queue config is malformed.
 */
export function validateHarnessQueue(queue: HarnessQueueConfig | undefined,): void {
  if (queue === undefined) { return; }
  if (
    !Number.isInteger(queue.maxConcurrent,) || queue.maxConcurrent < 1 ||
    queue.maxConcurrent > HARNESS_QUEUE_MAX_CONCURRENT_CEILING
  ) {
    throw new Error(
      `harness.queue.maxConcurrent must be an integer between 1 and ${HARNESS_QUEUE_MAX_CONCURRENT_CEILING}`,
    );
  }

  if (!queue.rateLimit || typeof queue.rateLimit !== "object") {
    throw new Error("harness.queue.rateLimit must be an object",);
  }

  for (const urgency of ["urgent", "normal", "background",] as const) {
    validateQueueRateLimitPolicy(`harness.queue.rateLimit.${urgency}`, queue.rateLimit[urgency],);
  }
}

/**
 * Validate one urgency-class rate-limit retry policy.
 * @param path - config path for error messages
 * @param policy - policy to validate
 * @throws {Error} If the policy is malformed.
 */
function validateQueueRateLimitPolicy(path: string, policy: HarnessQueueRateLimitPolicy | undefined,): void {
  if (!policy || typeof policy !== "object") {
    throw new Error(`${path} must be an object`,);
  }

  if (typeof policy.enabled !== "boolean") {
    throw new Error(`${path}.enabled must be a boolean`,);
  }

  if (!Number.isInteger(policy.maxAttempts,) || policy.maxAttempts < 1 || policy.maxAttempts > 20) {
    throw new Error(`${path}.maxAttempts must be an integer between 1 and 20`,);
  }

  if (!Number.isInteger(policy.baseDelayMs,) || policy.baseDelayMs < 0) {
    throw new Error(`${path}.baseDelayMs must be a non-negative integer`,);
  }

  if (!Number.isInteger(policy.maxDelayMs,) || policy.maxDelayMs < 0) {
    throw new Error(`${path}.maxDelayMs must be a non-negative integer`,);
  }

  if (policy.baseDelayMs > policy.maxDelayMs) {
    throw new Error(`${path}.baseDelayMs must be <= ${path}.maxDelayMs`,);
  }

  if (
    typeof policy.jitterRatio !== "number" || !Number.isFinite(policy.jitterRatio,) || policy.jitterRatio < 0 ||
    policy.jitterRatio > 1
  ) {
    throw new Error(`${path}.jitterRatio must be a finite number between 0 and 1`,);
  }

  if (typeof policy.respectResetAt !== "boolean") {
    throw new Error(`${path}.respectResetAt must be a boolean`,);
  }

  if (!Number.isInteger(policy.maxTotalWaitMs,) || policy.maxTotalWaitMs < 0) {
    throw new Error(`${path}.maxTotalWaitMs must be a non-negative integer`,);
  }
}
