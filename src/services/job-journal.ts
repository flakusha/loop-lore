// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Durable journal for the in-memory background job stores (`background_jobs`).
 *
 * Contract: `put` upserts one row keyed by the store's own job id and stamps
 * `owner_slug` from `resolveInstanceSlugOrNull()`; `release` deletes the row.
 * Both return synchronously and NEVER throw or reject — writes are queued and
 * applied by a serial drain, in call order per job id, so `put` immediately
 * followed by `release` can never leave a row behind. A payload that cannot
 * be serialized, and any storage failure, is logged at error level with
 * `{ kind, id }` and then dropped: the in-memory store stays the source of
 * truth for the live process. `flush()` resolves when the queue is empty.
 * A row exists only while the job is in flight.
 *
 * Decision table for all four journaled stores:
 *
 * | store       | durable? | boot behaviour (`interrupted-jobs` sweep)              |
 * |-------------|----------|--------------------------------------------------------|
 * | video       | yes      | a parked deferred job is resumed from its row at boot;  |
 * |             |          | any other in-flight job reappears as failed with        |
 * |             |          | `INTERRUPTED_BY_RESTART`.                               |
 * | matting     | yes      | never resumable (provider call gone): the job comes     |
 * |             |          | back as failed and the raw asset is healed out of       |
 * |             |          | `matting_pending` with the `#run` failure fallback.     |
 * | builder_run | yes      | never resumable: the run reappears as failed under its  |
 * |             |          | durable id with empty `results`.                        |
 * | export_sse  | yes      | never resumable (zip buffer gone): the job reappears    |
 * |             |          | as failed so the status poll reads terminal, not 404.   |
 */
import { type Kysely, } from "kysely";
import { resolveInstanceSlugOrNull, } from "../config/state-dir";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { safeJsonStringify, } from "../utils";

/** Job store kinds allowed in `background_jobs.kind` (CHECK-enforced). */
export const BACKGROUND_JOB_KINDS = ["video", "matting", "builder_run", "export_sse",] as const;

/** One of {@link BACKGROUND_JOB_KINDS}. */
export type BackgroundJobKind = (typeof BACKGROUND_JOB_KINDS)[number];

/** Human-readable failure every store writes on a job in flight at restart. */
export const INTERRUPTED_BY_RESTART = "interrupted by a server restart";

/** The durable snapshot a store journals for one in-flight job. */
export interface JournaledJob {
  readonly id: string;
  readonly kind: BackgroundJobKind;
  readonly ownerId: string;
  readonly status: string;
  readonly payload: unknown;
}

/** Fire-and-forget journal API. Writes never throw; `flush` awaits the drain. */
export interface JobJournal {
  /** Upsert the row for this in-flight job, replacing any prior snapshot. */
  put(job: JournaledJob,): void;
  /** Delete the row — the job reached a terminal state. */
  release(id: string, kind: BackgroundJobKind,): void;
  /** Resolves when every queued write has been applied (or dropped). */
  flush(): Promise<void>;
}

/** One queued write: an upsert of a journaled job, or a release by id. */
type Write =
  | { readonly kind: "put"; readonly job: JournaledJob & { readonly payload: string } }
  | { readonly kind: "release"; readonly id: string; readonly jobKind: BackgroundJobKind };

/** Module-level journal so stores can write through without new plumbing. */
let jobJournal: JobJournal | undefined;

/**
 * Wire (or unwire, with undefined) the process-wide job journal. Boot sets it
 * once; tests unwire in `afterEach`.
 * @param journal - the journal to install
 * @returns {void}
 */
export function setJobJournal(journal: JobJournal | undefined,): void {
  jobJournal = journal;
}

/**
 * The installed journal, or undefined when boot has not wired one (or a test
 * is running store-only). Callers must treat undefined as a no-op.
 * @returns {JobJournal | undefined}
 */
export function getJobJournal(): JobJournal | undefined {
  return jobJournal;
}

/**
 * Build a journal bound to the given Kysely instance. `put`/`release` enqueue
 * and return synchronously; a single drain applies writes serially so writes
 * for one job id always land in call order. Serialization and storage
 * failures are logged and dropped — never surfaced to the caller.
 * @param database - Kysely instance bound to the `background_jobs` table
 * @returns the journal; `flush()` awaits the pending queue
 */
export function createJobJournal(database: Kysely<DB>,): JobJournal {
  const log = getLogger().child({ module: "job-journal", },);
  const queue: Write[] = [];
  /** The running drain, or undefined while the queue is idle. */
  let inflight: Promise<void> | undefined;

  const enqueue = (write: Write,): void => {
    queue.push(write,);
    kick();
  };

  /** Apply queued writes serially; a failed write is logged and dropped. */
  async function drain(): Promise<void> {
    while (queue.length > 0) {
      const write = queue.shift();
      if (write === undefined) { break; }
      try {
        await apply(database, write,);
      } catch (error) {
        log.error("job-journal write failed", undefined, {
          kind: write.kind === "put" ? write.job.kind : "unknown",
          id: write.kind === "put" ? write.job.id : write.id,
          error: String(error,),
        },);
      }
    }
  }

  /** Start a drain when writes are waiting and none is running. */
  function kick(): void {
    if (inflight !== undefined || queue.length === 0) { return; }
    inflight = drain().finally(() => {
      inflight = undefined;
      kick();
    },);
  }

  return {
    put(job: JournaledJob,): void {
      const serialized = safeJsonStringify(job.payload,);
      if (!serialized.ok) {
        log.error("job-journal payload is not serializable; dropped", serialized.error, {
          kind: job.kind,
          id: job.id,
        },);

        return;
      }

      enqueue({ kind: "put", job: { ...job, payload: serialized.value, }, },);
    },
    release(id: string, jobKind: BackgroundJobKind,): void {
      enqueue({ kind: "release", id, jobKind, },);
    },
    // The `.finally` handler has already run when the awaited promise settles,
    // so a write enqueued during the last apply is picked up by the loop or the re-kick.
    async flush(): Promise<void> {
      while (queue.length > 0 || inflight !== undefined) {
        kick();
        await inflight;
      }
    },
  };
}

/**
 * Apply one queued write. Storage failures propagate to the drain, which
 * logs and drops them.
 * @param database - Kysely instance bound to `background_jobs`
 * @param write - the queued write
 */
async function apply(database: Kysely<DB>, write: Write,): Promise<void> {
  if (write.kind === "release") {
    await database
      .deleteFrom("background_jobs",)
      .where("id", "=", write.id,)
      .where("kind", "=", write.jobKind,)
      .execute();

    return;
  }

  const job = write.job;
  const now = new Date().toISOString();
  await database
    .insertInto("background_jobs",)
    .values({
      id: job.id,
      kind: job.kind,
      owner_id: job.ownerId,
      owner_slug: resolveInstanceSlugOrNull(),
      status: job.status,
      payload: job.payload,
      created_at: now,
      updated_at: now,
    },)
    .onConflict((conflict,) =>
      conflict.column("id",).doUpdateSet({
        owner_id: job.ownerId,
        owner_slug: resolveInstanceSlugOrNull(),
        status: job.status,
        payload: job.payload,
        updated_at: now,
      },)
    )
    .execute();
}
