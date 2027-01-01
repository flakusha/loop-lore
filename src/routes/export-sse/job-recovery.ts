// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Export SSE — boot restore for journaled `export_sse` rows. An export that
 * was in flight when the process died is NEVER resumable (the zip buffer
 * and the export pipeline are gone): it reappears in the store as terminal
 * `failed` with {@link INTERRUPTED_BY_RESTART} so `GET /api/export/status/…`
 * returns a terminal state instead of a 404, and its durable row is
 * released.
 */
import { INTERRUPTED_BY_RESTART, } from "../../services/job-journal";
import { toDate, } from "../../utils/date";
import { releaseExportJob, storeExportJob, } from "./jobs";
import type { ExportJob, } from "./types";

const STATUSES: readonly string[] = ["queued", "processing", "completed", "failed",];

/** Shape journaled for one in-flight export (never `zipBuffer`). */
export interface ExportJobRecord {
  id: string;
  userId: string;
  status: string;
  progress: number;
  total: number;
  currentStep: string;
  /** ISO timestamp. */
  createdAt: string;
  /** ISO timestamp, when already stamped. */
  completedAt?: string;
}

/** Structural guard for an `export_sse` payload read back from the journal. */
export function isExportJobRecord(value: unknown,): value is ExportJobRecord {
  if (typeof value !== "object" || value === null) { return false; }
  const r = value as Record<string, unknown>;
  const str = (v: unknown,): boolean => typeof v === "string";
  const num = (v: unknown,): boolean => typeof v === "number";
  const optStr = (v: unknown,): boolean => v === undefined || str(v,);

  return str(r.id,) && str(r.userId,) && str(r.status,) && STATUSES.includes(r.status as string,) &&
    num(r.progress,) && num(r.total,) && str(r.currentStep,) &&
    str(r.createdAt,) && optStr(r.completedAt,);
}

/**
 * Place a journaled export job back into the store as terminal `failed` and
 * release its durable row.
 * @param record - the durable snapshot read at boot
 * @returns the failed job now held by the store
 */
export function restoreExportJob(record: ExportJobRecord,): ExportJob {
  const job: ExportJob = {
    id: record.id,
    userId: record.userId,
    status: "failed",
    progress: record.progress,
    total: record.total,
    currentStep: record.currentStep,
    error: INTERRUPTED_BY_RESTART,
    createdAt: toDate(record.createdAt,),
    completedAt: new Date(),
  };

  storeExportJob(job,);
  releaseExportJob(job.id,);
  return job;
}
