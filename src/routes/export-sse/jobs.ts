// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import JSZip from "jszip";
import type { Kysely, } from "kysely";
import { loadConfig, } from "../../config/load";
import type { DB, } from "../../db/schema";
import { getJobJournal, } from "../../services/job-journal";
import { safeJsonStringify, } from "../../utils";
import {
  exportAssetsToZip,
  exportCharactersToZip,
  exportChatsToZip,
  exportLocationsToZip,
  exportStoryToZip,
  exportWorldsToZip,
  finalizeExportZip,
} from "../export-shared";
import type { ExportItem, } from "../export-shared";
import type { ExportJob, } from "./types";

/**
 * Insert a job into the live store and journal its in-flight row (payload
 * never carries `zipBuffer`).
 * @param job - the queued job
 * @returns {void}
 */
export function storeExportJob(job: ExportJob,): void {
  pruneJobs();
  jobs.set(job.id, job,);
  getJobJournal()?.put({
    id: job.id,
    kind: "export_sse",
    ownerId: job.userId,
    status: job.status,
    payload: {
      id: job.id,
      userId: job.userId,
      status: job.status,
      progress: job.progress,
      total: job.total,
      currentStep: job.currentStep,
      createdAt: job.createdAt.toISOString(),
      ...(job.completedAt ? { completedAt: job.completedAt.toISOString(), } : {}),
    },
  },);
}

/**
 * Settle a job: stamp `completedAt` when missing and release its durable
 * row — the choke point for `processExport`'s terminal transitions.
 * @param job - the job that reached a terminal state
 * @returns {void}
 */
export function settleExportJob(job: ExportJob,): void {
  if (!job.completedAt) { job.completedAt = new Date(); }
  releaseExportJob(job.id,);
}

/**
 * Release an export job's durable journal row.
 * @param jobId - the job that reached a terminal state
 * @returns {void}
 */
export function releaseExportJob(jobId: string,): void {
  getJobJournal()?.release(jobId, "export_sse",);
}

// Live in-memory job store, mirrored into `background_jobs` (kind
// `export_sse`) so a restart reappears in-flight jobs as terminal failed
// (see ./job-recovery.ts) — polls return a terminal state instead of a 404.
const jobs = new Map<string, ExportJob>();

/** How long a finished job (and its zip buffer) stays in memory. */
const JOB_TTL_MS = 30 * 60 * 1000;
/** Hard cap on retained jobs; the oldest finished jobs are evicted first. */
const MAX_JOBS = 100;

/**
 * Evict finished jobs past the TTL and bound the map size. Runs without
 * timers: called when a job is created and when one finishes. Finished jobs
 * hold their whole zip buffer, so leaving them in the Map forever leaked
 * memory for the process lifetime (BUG-export-sse-completed-zipbuffer-...
 * class fix, mirroring the other in-memory generation Maps).
 * @param now - current time (injectable for tests)
 * @returns {void}
 */
function pruneJobs(now = new Date(),): void {
  const cutoff = now.getTime() - JOB_TTL_MS;
  for (const [id, job,] of jobs) {
    if (job.completedAt && job.completedAt.getTime() < cutoff) {
      jobs.delete(id,);
    }
  }

  while (jobs.size > MAX_JOBS) {
    // Evict the oldest FINISHED job; a Map preserves insertion order, and
    // jobs are inserted at creation, so a scan finds the earliest finished one.
    let oldestId: string | undefined;
    let oldestAt = Infinity;
    for (const [id, job,] of jobs) {
      const at = job.completedAt?.getTime() ?? Infinity;
      if (at < oldestAt) {
        oldestAt = at;
        oldestId = id;
      }
    }

    if (oldestId === undefined) { break; }
    jobs.delete(oldestId,);
  }
}

/**
 * @param obj
 * @returns the payload wrapped as one SSE `data:` frame
 */
function sseData(obj: unknown,): string {
  const r = safeJsonStringify(obj,);
  return `data: ${r.ok ? r.value : '{"type":"error","error":"serialize failed"}'}\n\n`;
}

/** Validated SSE-export request body (same shape the plain export route takes). */
export interface ExportSseBody {
  include?: string[];
  format?: string;
  chat_ids?: string[];
}

/**
 * @param jobId
 * @param body - the ALREADY-PARSED request body (Elysia has consumed the
 *   request stream before this runs; re-reading it would throw and silently
 *   fall back to the default include list)
 * @param database
 * @param userId
 * @returns resolves once the job has finished and left the in-memory store
 */
async function processExport(
  jobId: string,
  body: ExportSseBody,
  database: Kysely<DB>,
  userId: string,
): Promise<void> {
  const job = jobs.get(jobId,);
  if (!job) { return; }

  try {
    const include = body.include ?? ["characters", "chats",];
    const format = body.format ?? "json";
    const chatIds = body.chat_ids;

    const zip = new JSZip();
    const counts: Record<string, number> = {};
    const checksums: Record<string, string> = {};
    const assetManifest: ExportItem[] = [];

    // Calculate total items for progress
    let totalItems = 0;

    if (include.includes("characters",)) {
      const charCount = await database
        .selectFrom("actors",)
        .select(({ fn, },) => [fn.count<number>("id",).as("count",),])
        .where("actor_type", "=", "character",)
        .where("user_id", "=", userId,)
        .executeTakeFirst();

      totalItems += charCount?.count ?? 0;
    }

    if (include.includes("chats",)) {
      const chatCount = await database
        .selectFrom("chats",)
        .select(({ fn, },) => [fn.count<number>("id",).as("count",),])
        .where("created_by", "=", userId,)
        .executeTakeFirst();

      totalItems += chatCount?.count ?? 0;
    }

    if (include.includes("worlds",)) {
      const worldCount = await database
        .selectFrom("worlds",)
        .select(({ fn, },) => [fn.count<number>("id",).as("count",),])
        .where("owner_id", "=", userId,)
        .executeTakeFirst();

      totalItems += worldCount?.count ?? 0;
    }

    if (include.includes("assets",)) {
      const assetCount = await database
        .selectFrom("assets",)
        .select(({ fn, },) => [fn.count<number>("id",).as("count",),])
        .where("owner_id", "=", userId,)
        .executeTakeFirst();

      totalItems += assetCount?.count ?? 0;
    }

    if (include.includes("locations",)) {
      const locCount = await database
        .selectFrom("locations",)
        .innerJoin("worlds", "worlds.id", "locations.world_id",)
        .select(({ fn, },) => [fn.count<number>("locations.id",).as("count",),])
        .where("worlds.owner_id", "=", userId,)
        .executeTakeFirst();

      totalItems += locCount?.count ?? 0;
    }

    if (include.includes("story",)) {
      const worldCount = await database
        .selectFrom("worlds",)
        .select(({ fn, },) => [fn.count<number>("id",).as("count",),])
        .where("owner_id", "=", userId,)
        .executeTakeFirst();

      totalItems += worldCount?.count ?? 0;
    }

    job.total = totalItems;
    job.progress = 0;
    job.currentStep = "Starting export...";
    job.status = "processing";

    let processedItems = 0;
    const onItem = (item: ExportItem,): void => {
      assetManifest.push(item,);
      processedItems++;
      job.progress = processedItems;
    };

    const exportCtx = {
      database,
      userId,
      zip,
      checksums,
      format,
      chatIds,
      counts,
      onItem,
      // BUG-regex-transform-runs-at-store-time-not-render-time: pass the
      // loaded config so per-message transforms match the user-visible
      // pipeline at export time.
      config: loadConfig(),
      requestId: job.id,
    };

    // Export characters
    if (include.includes("characters",)) {
      job.currentStep = "Exporting characters...";
      await exportCharactersToZip(exportCtx,);
    }

    // Export chats
    if (include.includes("chats",)) {
      job.currentStep = "Exporting chats...";
      await exportChatsToZip(exportCtx,);
    }

    // Export worlds
    if (include.includes("worlds",)) {
      job.currentStep = "Exporting worlds...";
      await exportWorldsToZip(exportCtx,);
    }

    // Export locations
    if (include.includes("locations",)) {
      job.currentStep = "Exporting locations...";
      await exportLocationsToZip(exportCtx,);
    }

    // Export story state
    if (include.includes("story",)) {
      job.currentStep = "Exporting story state...";
      await exportStoryToZip(exportCtx,);
    }

    // Export assets
    if (include.includes("assets",)) {
      job.currentStep = "Exporting assets...";
      await exportAssetsToZip(exportCtx,);
    }

    // Build metadata + manifest, then generate the ZIP
    const now = new Date();
    const zipBuffer = await finalizeExportZip({
      zip,
      checksums,
      counts,
      userId,
      now,
      format,
      include,
      assetManifest,
    },);

    // Store the ZIP buffer in the job
    job.zipBuffer = zipBuffer;
    job.status = "completed";
    job.completedAt = new Date();
    job.progress = job.total;
    job.currentStep = "Export completed";
    settleExportJob(job,);
    // The buffer now sits in the Map — bound the retention immediately.
    pruneJobs(job.completedAt,);
  } catch (error) {
    job.status = "failed";
    job.error = error instanceof Error ? error.message : "Unknown error";
    settleExportJob(job,);
  }
}

export { jobs, processExport, pruneJobs, sseData, };
