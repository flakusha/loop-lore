// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Age-based sweep for orphaned story turns.
 *
 * `recordGmTurn` always inserts `status: pending`, and the persisted
 * lifecycle only moves a turn when `acceptResponse` (or the escalate
 * route) writes a terminal status. Turns whose accept/step path never
 * completes — the HTTP story-step route has no accept call, an accept
 * branch used to return without writing, a process died mid-turn —
 * would otherwise stay `pending` forever. This sweep mirrors
 * `src/async/restart-reconcile.ts`: one bounded, status-CAS update sets
 * stale pending rows to `failed` with a `completed_at` stamp. There is
 * no `abandoned` turn status in the enum; `failed` is the existing
 * abandonment state (`pending → failed` is legal in the turn machine,
 * and `failed → regenerating | escalated` keeps a revived turn legal).
 */
import type { Kysely, } from "kysely";
import { TurnStatus, } from "../../db/enums-story/turns";
import type { DB, } from "../../db/schema";
import { toDate, } from "../../utils/date";

/**
 * Age after which a still-`pending` story turn is abandoned.
 *
 * 24h mirrors the in-tree idle TTLs (`MAX_WORKTREE_IDLE_MS` in
 * `src/agent/cleanup.ts`, `WORKFLOW_SESSION_TTL_MS`): an LLM turn
 * resolves in-process within seconds, and even a human-GM turn left
 * awaiting a reply for a full day is treated as abandoned rather than
 * open forever. A revived `failed` turn can still escalate/regenerate.
 */
export const STORY_TURN_PENDING_STALE_MS = 24 * 60 * 60 * 1000;

/** Outcome of one stale-pending sweep pass. */
export interface StoryTurnSweepSummary {
  /** Rows transitioned `pending` → `failed`. */
  failed: number;
}

/** Knobs for {@link sweepStaleStoryTurns}. */
export interface StoryTurnSweepOptions {
  /** Clock used to stamp `completed_at`; defaults to `new Date()`. */
  readonly now?: () => Date;
  /** Staleness threshold (ms); defaults to {@link STORY_TURN_PENDING_STALE_MS}. */
  readonly staleMs?: number;
  /** Max rows one pass may transition; defaults to 500. Re-run to drain more. */
  readonly batchSize?: number;
}

/**
 * Fail `pending` story turns older than the staleness threshold.
 *
 * Bounded-batch + CAS-safe: ids are selected under the stale predicate
 * (oldest first, capped at `batchSize`), then updated only where the
 * row still matches that predicate — a turn accepted concurrently
 * between select and update is never overwritten. Idempotent: a
 * transitioned row no longer matches `status = pending`, so a rerun
 * is a no-op.
 * @param database Kysely instance bound to the story tables.
 * @param options Optional clock/threshold/batch overrides.
 * @returns Counts of transitioned rows.
 * @throws Propagates database failures.
 */
export async function sweepStaleStoryTurns(
  database: Kysely<DB>,
  options: StoryTurnSweepOptions = {},
): Promise<StoryTurnSweepSummary> {
  const now = (options.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  const cutoff = toDate(now.getTime() - (options.staleMs ?? STORY_TURN_PENDING_STALE_MS),).toISOString();

  const stale = await database
    .selectFrom("story_turns",)
    .select("id",)
    .where("status", "=", TurnStatus.Pending,)
    .where("created_at", "<", cutoff,)
    .orderBy("created_at", "asc",)
    .limit(options.batchSize ?? 500,)
    .execute();

  if (stale.length === 0) { return { failed: 0, }; }

  const result = await database
    .updateTable("story_turns",)
    .set({
      status: TurnStatus.Failed,
      completed_at: nowIso,
      updated_at: nowIso,
    },)
    .where("id", "in", stale.map((row,) => row.id),)
    .where("status", "=", TurnStatus.Pending,)
    .where("created_at", "<", cutoff,)
    .executeTakeFirst();

  // bun:sqlite under the installed Kysely reports the affected-row count in
  // `numUpdatedRows` (bigint) — same unwrapping as restart-reconcile.ts.
  return { failed: Number(result.numUpdatedRows ?? 0n,), };
}
