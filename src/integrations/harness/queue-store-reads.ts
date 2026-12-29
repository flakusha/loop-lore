// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * queue-store-reads.ts — the queue store's read/list surface, split from the
 * lifecycle writes in ./queue-store so the store stays within its size
 * budget. Re-exported by ./queue-store, which remains the import point.
 */
import { type Kysely, } from "kysely";

import { HarnessQueueTurnStatus, } from "../../db/enums";
import { type DB, } from "../../db/schema";
import { type QueuedTurnRow, } from "./queue-store";

/** One turn row by id, or null. */
export async function getQueuedTurn(
  database: Kysely<DB>,
  id: string,
): Promise<QueuedTurnRow | null> {
  const rows = await database
    .selectFrom("harness_queue_turns",)
    .selectAll()
    .where("id", "=", id,)
    .limit(1,)
    .execute();

  return rows[0] ?? null;
}

/** Hard ceiling on a caller-supplied queue page size. */
export const MAX_QUEUE_LIMIT = 500;

/** Listing options: newest first, optional filters, bounded page. */
export interface ListQueuedTurnsOptions {
  /** Restrict to one batch's turns. */
  batchId?: string;
  /** Restrict to one lifecycle state; unknown values never match a row. */
  status?: HarnessQueueTurnStatus;
  /** Page size; default 100, hard-capped at {@link MAX_QUEUE_LIMIT}. */
  limit?: number;
}

/** List turns, newest first. */
export async function listQueuedTurns(
  database: Kysely<DB>,
  options: ListQueuedTurnsOptions = {},
): Promise<QueuedTurnRow[]> {
  const requested = options.limit ?? 100;
  const limit = Number.isFinite(requested,) && requested > 0
    ? Math.min(Math.trunc(requested,), MAX_QUEUE_LIMIT,)
    : 100;

  return await database
    .selectFrom("harness_queue_turns",)
    .selectAll()
    .$if(options.batchId !== undefined, (qb,) => qb.where("batch_id", "=", options.batchId!,),)
    .$if(options.status !== undefined, (qb,) => qb.where("status", "=", options.status!,),)
    .orderBy("created_at", "desc",)
    .orderBy("id", "desc",)
    .limit(limit,)
    .execute();
}

/** Ids of the `running` rows owned by exactly `instanceSlug`. This is the
 * boot-recovery predicate: `recoverInterruptedTurns` fails exactly these
 * rows, and an operator preview reports `length` so count and write cannot
 * drift. Turns owned by another instance and ownerless pre-105 rows are
 * never listed.
 * @param database - the queue's database
 * @param options - the owning instance's slug
 * @returns the ids, unordered
 */
export async function listInterruptedTurns(
  database: Kysely<DB>,
  options: { instanceSlug: string },
): Promise<string[]> {
  const rows = await database
    .selectFrom("harness_queue_turns",)
    .select("id",)
    .where("status", "=", HarnessQueueTurnStatus.Running,)
    .where("owner_slug", "=", options.instanceSlug,)
    .execute();

  return rows.map((row,) => row.id);
}

/**
 * Earliest still-deferred wake time strictly after now, or null when none are.
 * Past-due rows are already claimable, so returning them would busy-loop the
 * pump while their profile is occupied.
 * @param database - queue database
 * @param now - ISO cutoff timestamp
 * @returns ISO timestamp of the next deferred attempt, or null
 */
export async function nextQueuedAttemptAt(
  database: Kysely<DB>,
  now: string,
): Promise<string | null> {
  const row = await database
    .selectFrom("harness_queue_turns",)
    .select("next_attempt_at",)
    .where("status", "=", HarnessQueueTurnStatus.Queued,)
    .where("next_attempt_at", "is not", null,)
    .where("next_attempt_at", ">", now,)
    .orderBy("next_attempt_at", "asc",)
    .limit(1,)
    .executeTakeFirst();

  return row?.next_attempt_at ?? null;
}

/**
 * Live occupancy: queued and running rows only, grouped by profile. Reads
 * two narrow columns — never prompts, credentials or DB-internal ids.
 * @param database - queue database
 * @returns one row per profile with a live turn, sorted by profile.
 */
export async function queueOccupancy(
  database: Kysely<DB>,
): Promise<Array<{ profile: string; queued: number; running: number }>> {
  const rows = await database
    .selectFrom("harness_queue_turns",)
    .select((eb,) => ["profile", "status", eb.fn.countAll<number>().as("count",),])
    .where("status", "in", [HarnessQueueTurnStatus.Queued, HarnessQueueTurnStatus.Running,],)
    .groupBy(["profile", "status",],)
    .execute();

  const byProfile = new Map<string, { profile: string; queued: number; running: number }>();
  for (const row of rows) {
    const entry = byProfile.get(row.profile,) ?? { profile: row.profile, queued: 0, running: 0, };
    entry[row.status === HarnessQueueTurnStatus.Queued ? "queued" : "running"] = Number(row.count,);
    byProfile.set(row.profile, entry,);
  }

  return [...byProfile.values(),].sort((a, b,) => a.profile < b.profile ? -1 : a.profile > b.profile ? 1 : 0);
}
