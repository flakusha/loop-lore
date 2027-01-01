// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boot restore for journaled video jobs.
 *
 * A parked deferred job (pending, deferred, scheduled, never started) is the
 * ONLY resumable shape: it goes back into the store with its `resume`
 * closure re-armed through `startVideoRender`, so the lazy pump can start
 * the render when it comes due. Any other in-flight shape was mid-render
 * when the process died and no provider handle survives, so it reappears in
 * the store as `failed` with {@link INTERRUPTED_BY_RESTART} — its status
 * poll returns a terminal state instead of a 404.
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { INTERRUPTED_BY_RESTART, } from "../services/job-journal";
import { registerDiscardOnCancel, } from "./cancellation-actions/side-effects";
import { userApiKeyResolver, } from "./providers/user-api-key";
import { startVideoRender, } from "./video-gen-route";
import { reviveVideoJob, type VideoJobRecord, } from "./video-job-record";
import { failVideoJob, getVideoJob, storeVideoJob, } from "./video-jobs";

/** Restore outcome for one video job record. */
export type VideoRestoreOutcome = "resumed" | "interrupted";

/**
 * Place a journaled video job back into the store.
 * @param record - the durable snapshot read at boot
 * @param options - config + database for the re-resolved API key and upload dir
 * @returns `resumed` when the parked job's pump closure was re-armed
 */
export function restoreVideoJob(
  record: VideoJobRecord,
  options: { config: Config; database: Kysely<DB> },
): VideoRestoreOutcome {
  storeVideoJob(reviveVideoJob(record,),);

  const parked = record.status === "pending" &&
    record.deferred === true &&
    typeof record.scheduledFor === "number" &&
    record.started !== true;

  if (!parked) {
    failVideoJob(record.id, INTERRUPTED_BY_RESTART, 500,);
    return "interrupted";
  }

  // Re-bind the current active chat's cancel handle when one exists; a boot
  // restore normally has no active attempt, so this degrades to
  // NEVER_DISCARDED and the render binds again when the pump resumes it.
  const discard = registerDiscardOnCancel(record.chatId, "other", record.id,);
  const job = getVideoJob(record.id,);
  if (!job) { return "interrupted"; }

  startVideoRender(job, {
    generationTimeout: record.providers.length > 0
      ? Math.max(...record.providers.map((provider,) => provider.generationTimeout ?? 0),)
      : 0,
    resolveApiKey: userApiKeyResolver({
      userId: record.ownerId,
      config: options.config,
      db: options.database,
    },),
    database: options.database,
    uploadDir: options.config.assets.uploadDir,
    discard,
  },);

  if (typeof getVideoJob(record.id,)?.resume === "function") { return "resumed"; }
  failVideoJob(record.id, INTERRUPTED_BY_RESTART, 500,);
  return "interrupted";
}
