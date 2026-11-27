// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Matting — boot restore for journaled jobs (`background_jobs`, kind
 * `matting`). A matting job that was in flight when the process died is
 * NEVER resumable (the provider call handle is gone): it reappears in the
 * in-memory store as `failed` with {@link INTERRUPTED_BY_RESTART} so its
 * poll returns a terminal state instead of a 404, its durable row is
 * released, and the raw asset's `alpha_status` is healed out of
 * `matting_pending` with the same fallback `MattingService.#run` applies on
 * failure (`matted` before → `raw`, otherwise `matting_failed`) — without
 * the heal the asset would sit in `matting_pending` until someone re-enqueues.
 */
import type { Kysely, } from "kysely";
import { AssetAlphaStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { INTERRUPTED_BY_RESTART, } from "../../services/job-journal";
import { releaseJob, storeJob, } from "./job-store";
import type { MattingJob, MattingJobId, MattingJobStatus, } from "./types";

const STATUSES: readonly string[] = ["pending", "running", "completed", "failed", "cancelled",];

/** Structural guard for a `matting` payload read back from the journal. */
export function isMattingJobRecord(value: unknown,): value is MattingJob {
  if (typeof value !== "object" || value === null) { return false; }
  const r = value as Record<string, unknown>;
  const str = (v: unknown,): boolean => typeof v === "string";
  const optStr = (v: unknown,): boolean => v === undefined || str(v,);

  return str(r.id,) && str(r.assetId,) && str(r.ownerId,) && str(r.providerName,) &&
    str(r.status,) && STATUSES.includes(r.status as MattingJobStatus,) &&
    str(r.previousStatus,) && str(r.startedAt,) &&
    optStr(r.mattedAssetId,) && optStr(r.error,) && optStr(r.completedAt,);
}

/**
 * Place a journaled matting job back into the store as terminal `failed`,
 * release its durable row and heal the asset's alpha status.
 * @param record - the durable snapshot read at boot
 * @param options - database for the alpha-status heal
 * @returns nothing; the store now holds a terminal failed job
 */
export async function restoreMattingJob(
  record: MattingJob,
  options: { database: Kysely<DB> },
): Promise<void> {
  const job: MattingJob = {
    ...record,
    id: record.id as MattingJobId,
    status: "failed",
    error: INTERRUPTED_BY_RESTART,
    completedAt: new Date().toISOString(),
  };

  storeJob(job,);
  releaseJob(job.id,);

  if (record.previousStatus === AssetAlphaStatus.Matted) {
    await healAlphaStatus(options.database, record.assetId, AssetAlphaStatus.Raw,);
  } else {
    await healAlphaStatus(options.database, record.assetId, AssetAlphaStatus.MattingFailed,);
  }
}

/**
 * Heal the raw asset out of `matting_pending`, only when it is still there.
 * @param database - Kysely instance bound to `assets`
 * @param assetId - the raw source asset
 * @param status - the fallback alpha status to restore
 */
async function healAlphaStatus(
  database: Kysely<DB>,
  assetId: string,
  status: AssetAlphaStatus,
): Promise<void> {
  await database
    .updateTable("assets",)
    .set({ alpha_status: status, },)
    .where("id", "=", assetId,)
    .where("alpha_status", "=", AssetAlphaStatus.MattingPending,)
    .execute();
}
