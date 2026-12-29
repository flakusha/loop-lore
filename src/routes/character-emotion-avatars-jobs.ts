// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Client-safe serialization for emotion-avatar batch job status responses.
import type { BatchGenerationJob, } from "../characters/services/emotion-avatar-service/types";

/**
 * Redact raw background-task error text before exposing a job over HTTP.
 * Raw causes stay in server logs / durable rows; clients get a generic reason.
 * @param job - Service-owned job snapshot
 * @returns Client-safe job snapshot
 */
export function serializeJobForClient(job: BatchGenerationJob,): BatchGenerationJob {
  return {
    ...job,
    ...(job.error !== undefined ? { error: "Batch generation failed", } : {}),
    results: job.results.map((result,) =>
      result.error === undefined || result.error === "Cancelled by user"
        ? result
        : { ...result, error: "Generation failed", }
    ),
  };
}
