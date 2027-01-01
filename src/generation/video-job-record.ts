// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Durable snapshot of one video job (`VideoJob` minus its closures) and the
 * journal glue for the video store.
 *
 * Secret handling: `VideoProviderConfig.apiKey` (the reverse-proxy Bearer
 * credential) is EXCLUDED from the record — the resumed render re-resolves
 * its key through `resolveApiKey`, so no credential ever reaches the
 * `background_jobs.payload` column.
 */
import type { VideoProviderConfig, } from "../config/schema";
import {
  getJobJournal,
  type JournaledJob,
} from "../services/job-journal";
import type { VideoJob, VideoJobAsset, VideoJobStatus, } from "./video-jobs";

/** Provider snapshot without the credential field. */
type PublicProviderConfig = Omit<VideoProviderConfig, "apiKey">;

/** `VideoJob` without the `cancel`/`resume` closures — JSON-safe. */
export interface VideoJobRecord {
  id: string;
  ownerId: string;
  status: VideoJobStatus;
  request: VideoJob["request"];
  chatId?: string;
  messageId?: string;
  providers: PublicProviderConfig[];
  deadline: number;
  createdAt: number;
  completedAt?: number;
  asset?: VideoJobAsset;
  error?: string;
  errorStatus?: number;
  deferred?: boolean;
  scheduledFor?: number | null;
  retryOf?: string;
  started?: boolean;
  /** Cancelled jobs stay flagged across journal snapshot/restore. */
  discarded?: boolean;
}

/**
 * Snapshot a live job into its durable record, stripping provider secrets.
 * @param job - the in-flight job
 * @returns the JSON-safe record
 */
export function toVideoJobRecord(job: VideoJob,): VideoJobRecord {
  const { cancel: _cancel, resume: _resume, providers, ...rest } = job;
  return {
    ...rest,
    providers: providers.map(({ apiKey: _apiKey, ...publicProvider },) => publicProvider),
  };
}

/**
 * Rebuild a job from its record. The closures are absent — a resumed render
 * re-arms `resume` through `startVideoRender`; `cancel` is only live while a
 * render runs, and a restored job never resumes a running render.
 * @param record - the durable snapshot
 * @returns the job to place back in the in-memory store
 */
export function reviveVideoJob(record: VideoJobRecord,): VideoJob {
  return { ...record, providers: [...record.providers,] as VideoProviderConfig[], };
}

/** Structural guard for an unknown payload read back from the journal. */
export function isVideoJobRecord(value: unknown,): value is VideoJobRecord {
  if (typeof value !== "object" || value === null) { return false; }
  const record = value as Record<string, unknown>;
  const words: readonly string[] = ["pending", "done", "failed",];

  return typeof record.id === "string" &&
    typeof record.ownerId === "string" &&
    typeof record.status === "string" && words.includes(record.status,) &&
    typeof record.request === "object" && record.request !== null &&
    Array.isArray(record.providers,) &&
    typeof record.deadline === "number" &&
    typeof record.createdAt === "number" &&
    optional(record.chatId, isString,) &&
    optional(record.messageId, isString,) &&
    optional(record.completedAt, isNumber,) &&
    optional(record.asset, (v,) => typeof v === "object" && v !== null,) &&
    optional(record.error, isString,) &&
    optional(record.errorStatus, isNumber,) &&
    optional(record.deferred, (v,) => typeof v === "boolean",) &&
    optional(record.scheduledFor, (v,) => v === null || isNumber(v,),) &&
    optional(record.retryOf, isString,) &&
    optional(record.started, (v,) => typeof v === "boolean",) &&
    optional(record.discarded, (v,) => typeof v === "boolean",);
}

/**
 * Journal the job's current shape. No-op when no journal is wired.
 * @param job - the in-flight job
 * @returns {void}
 */
export function journalVideoJob(job: VideoJob,): void {
  getJobJournal()?.put(
    {
      id: job.id,
      kind: "video",
      ownerId: job.ownerId,
      status: job.status,
      payload: toVideoJobRecord(job,),
    } satisfies JournaledJob,
  );
}

/**
 * Delete the job's durable row. No-op when no journal is wired.
 * @param jobId - the job that reached a terminal state
 * @returns {void}
 */
export function releaseVideoJob(jobId: string,): void {
  getJobJournal()?.release(jobId, "video",);
}

function isString(value: unknown,): boolean {
  return typeof value === "string";
}

function isNumber(value: unknown,): boolean {
  return typeof value === "number";
}

function optional(value: unknown, check: (v: unknown,) => boolean,): boolean {
  return value === undefined || check(value,);
}
