// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chain runs — boot restore for journaled `builder_run` rows. A run that
 * was in flight when the process died is NEVER resumable (step handlers and
 * their responses are gone): it reappears in the store as terminal `failed`
 * with {@link INTERRUPTED_BY_RESTART} under its durable id, with empty
 * `results`, so its poll returns a terminal state instead of a 404, and its
 * durable row is released.
 */
import { INTERRUPTED_BY_RESTART, } from "../../services/job-journal";
import { type ChainRunJob, type ChainRunStatus, insertRunJob, releaseRunJob, } from "./run-job-store";

const STATUSES: readonly string[] = ["pending", "running", "completed", "failed",];

/** Shape journaled for one in-flight run (no `results`). */
export interface ChainRunJobRecord {
  id: string;
  ownerId: string;
  chainId: string;
  status: ChainRunStatus;
  totalSteps: number;
  completedSteps: number;
}

/** Structural guard for a `builder_run` payload read back from the journal. */
export function isChainRunJobRecord(value: unknown,): value is ChainRunJobRecord {
  if (typeof value !== "object" || value === null) { return false; }
  const r = value as Record<string, unknown>;
  const num = (v: unknown,): boolean => typeof v === "number";

  return typeof r.id === "string" &&
    typeof r.ownerId === "string" &&
    typeof r.chainId === "string" &&
    typeof r.status === "string" && STATUSES.includes(r.status,) &&
    num(r.totalSteps,) && num(r.completedSteps,);
}

/**
 * Place a journaled chain run back into the store as terminal `failed` and
 * release its durable row.
 * @param record - the durable snapshot read at boot
 * @returns the failed job now held by the store
 */
export function restoreChainRunJob(record: ChainRunJobRecord,): ChainRunJob {
  const job: ChainRunJob = {
    ...record,
    status: "failed",
    results: [],
    error: INTERRUPTED_BY_RESTART,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
  };

  insertRunJob(job,);
  releaseRunJob(job.id,);
  return job;
}
