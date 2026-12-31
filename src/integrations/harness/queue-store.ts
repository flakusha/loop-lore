// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 350
// Raised from 266: the chat-enqueue per-user active-turn cap adds one atomic
// conditional insert path alongside the existing queued-turn insert.

/**
 * queue-store.ts — DB persistence for the harness turn queue
 * (TASK-harness-multi-agent-turn-queue).
 *
 * Row operations over `harness_queue_turns` (migration 100) and nothing
 * else — no scheduling logic; the pump lives in `queue.ts`. The queue's
 * crash safety is "the row IS the state", so the store only moves rows
 * between states and never interprets them.
 *
 * Concurrency: claim and boot recovery are safe across processes sharing one
 * database. The claim is one conditional UPDATE ... RETURNING whose subquery
 * checks the profile's in-flight state in the DB, so a losing UPDATE returns
 * no row and the caller never executes a turn it did not win. Recovery only
 * fails rows owned by the booting instance (rows claimed before migration
 * 105 have no owner and are left alone).
 */
import { type Generated, type Kysely, sql, type Transaction, } from "kysely";
import { HarnessQueueErrorCode, HarnessQueueTurnStatus, } from "../../db/enums";
import { type DB, type HarnessQueueTurns, } from "../../db/schema";
import { type HarnessEffortLevel, } from "./adapter-types";
import { listInterruptedTurns, } from "./queue-store-reads";

/** Why the queue refused an operation. Machine-readable, never a thrown string. */
export type HarnessQueueCode =
  | "harness_disabled"
  | "empty_batch"
  | "duplicate_turn_key"
  | "generation_paused"
  | "requester_cap_exceeded";

/** A refused queue operation. */
export class HarnessQueueError extends Error {
  /** Machine-readable reason. */
  readonly code: HarnessQueueCode;

  /**
   * @param code - why the operation was refused
   * @param message - human-readable detail
   */
  constructor(code: HarnessQueueCode, message: string,) {
    super(message,);
    this.name = "HarnessQueueError";
    this.code = code;
  }
}

/**
 * The row as the service reads it: the Kysely `Generated<>` wrappers (a
 * column with a DB default) are stripped — the queue never INSERTs a read
 * row, it only observes one, so the wrapper adds nothing but noise.
 */
export type QueuedTurnRow = {
  [K in keyof HarnessQueueTurns]: HarnessQueueTurns[K] extends Generated<infer T> ? T : HarnessQueueTurns[K];
};

/** An enqueue-time insert: everything the queue needs to run a turn later. */
export interface InsertQueuedTurn {
  /** The turn row id (minted by the service). */
  id: string;
  /** The batch the turn belongs to. */
  batchId: string;
  /** The admin-configured profile the turn dispatches to. */
  profile: string;
  /** The prompt the harness works on. */
  prompt: string;
  /** The chat the turn's rows land in. */
  chatId: string;
  /** The actor the turn's rows are attributed to. */
  actorId: string;
  /** The enqueueing principal, re-presented to the gate at dispatch time. */
  requestedBy: string;
  /** The enqueueing principal's site role; null when unauthenticated. */
  requestedRole: string | null;
  /** Canonical worktree branch ref, resolved by the server before insert. */
  worktreeRef?: string;
  /** Optional correlation id, passed through to the dispatch. */
  turnKey?: string;
  /** Explicit provider/id model override, persisted for the dispatch. */
  requestedModel?: string | null;
  /** Reasoning-effort level, persisted for the dispatch; null = the harness default. */
  effort?: HarnessEffortLevel | null;
  /** Requested persona, persisted for the dispatch; its voice resolves live there. */
  personaId?: string | null;
  /** Higher values claim first; 0 keeps plain FIFO. */
  priority?: number;
  /** Absolute admission deadline (ISO 8601); null never expires. */
  deadlineAt?: string | null;
  /** Earliest time this queued turn may be claimed (ISO); null = immediate. */
  nextAttemptAt?: string | null;
  /** Enqueue timestamp (ISO, ms) — the FIFO tie-break within a priority. */
  createdAt: string;
}

/** Options for {@link insertQueuedTurns}. */
export interface InsertQueuedTurnsOptions {
  /**
   * Cap on active (`queued` + `running`) turns held by the batch's requester.
   * The check and insert run as one conditional SQL statement so concurrent
   * enqueues cannot overrun the cap.
   */
  maxActiveTurnsPerUser?: number;
}

/** The human-readable refusal for a per-user active-turn cap. */
function requesterCapMessage(maxActiveTurnsPerUser: number,): string {
  return `per-user active-turn cap exceeded (max ${maxActiveTurnsPerUser})`;
}

/** Normalize one turn to the table row shape shared by both insert paths. */
function queuedTurnRow(turn: InsertQueuedTurn,) {
  return {
    id: turn.id,
    batch_id: turn.batchId,
    profile: turn.profile,
    prompt: turn.prompt,
    status: HarnessQueueTurnStatus.Queued,
    chat_id: turn.chatId,
    actor_id: turn.actorId,
    requested_by: turn.requestedBy,
    requested_role: turn.requestedRole,
    turn_key: turn.turnKey ?? null,
    requested_model: turn.requestedModel ?? null,
    effort: turn.effort ?? null,
    persona_id: turn.personaId ?? null,
    priority: turn.priority ?? 0,
    deadline_at: turn.deadlineAt ?? null,
    next_attempt_at: turn.nextAttemptAt ?? null,
    worktree_ref: turn.worktreeRef ?? null,
    created_at: turn.createdAt,
  };
}

type QueuedTurnInsertRow = ReturnType<typeof queuedTurnRow>;

/**
 * Conditional insert that atomically enforces the requester active-turn cap
 * (all rows in one batch share `requested_by`).
 */
async function insertCappedQueuedTurns(
  database: Kysely<DB>,
  rows: QueuedTurnInsertRow[],
  cap: number,
): Promise<void> {
  if (rows.length === 0) { return; }
  if (rows.length > cap) {
    throw new HarnessQueueError("requester_cap_exceeded", requesterCapMessage(cap,),);
  }

  const requester = rows[0]!.requested_by;
  const values = rows.map((row,) =>
    sql`(
    ${row.id}, ${row.batch_id}, ${row.profile}, ${row.prompt}, ${row.status},
    ${row.chat_id}, ${row.actor_id}, ${row.requested_by}, ${row.requested_role},
    ${row.turn_key}, ${row.requested_model}, ${row.effort}, ${row.persona_id},
    ${row.priority}, ${row.deadline_at}, ${row.next_attempt_at},
    ${row.worktree_ref}, ${row.created_at}
  )`
  );

  const result = await sql`
    INSERT INTO harness_queue_turns (
      id, batch_id, profile, prompt, status, chat_id, actor_id, requested_by,
      requested_role, turn_key, requested_model, effort, persona_id, priority,
      deadline_at, next_attempt_at, worktree_ref, created_at
    )
    SELECT
      column1, column2, column3, column4, column5, column6, column7, column8,
      column9, column10, column11, column12, column13, column14, column15,
      column16, column17, column18
    FROM (VALUES ${sql.join(values, sql`, `,)})
    WHERE (
      SELECT COUNT(*) FROM harness_queue_turns
      WHERE requested_by = ${requester}
        AND status IN (${HarnessQueueTurnStatus.Queued}, ${HarnessQueueTurnStatus.Running})
    ) + ${rows.length} <= ${cap}
  `.execute(database,);

  if (Number(result.numAffectedRows ?? 0,) !== rows.length) {
    throw new HarnessQueueError("requester_cap_exceeded", requesterCapMessage(cap,),);
  }
}

/**
 * Insert a batch's rows, all `queued`.
 * @throws {HarnessQueueError} `duplicate_turn_key` when the live-turn index
 * refuses a profile/turn_key pair already queued or running;
 * `requester_cap_exceeded` when an option's per-user active-turn cap would be
 * exceeded. The conditional insert makes the cap atomic with the write.
 */
export async function insertQueuedTurns(
  database: Kysely<DB>,
  turns: InsertQueuedTurn[],
  options: InsertQueuedTurnsOptions = {},
): Promise<void> {
  const rows = turns.map(queuedTurnRow,);

  try {
    const cap = options.maxActiveTurnsPerUser;
    if (cap !== undefined) {
      await insertCappedQueuedTurns(database, rows, cap,);
      return;
    }

    await database
      .insertInto("harness_queue_turns",)
      .values(rows,)
      .execute();
  } catch (error) {
    if (error instanceof HarnessQueueError) { throw error; }

    const message = error instanceof Error ? error.message : "";
    if (
      message.includes(
        "UNIQUE constraint failed: harness_queue_turns.profile, harness_queue_turns.turn_key",
      )
    ) {
      throw new HarnessQueueError("duplicate_turn_key", "a live turn already uses this profile and turn_key",);
    }

    throw error;
  }
}

/**
 * Claim the highest-priority queued turn whose profile is free, oldest first
 * at equal priority. The DB
 * check and the claim are one statement: SQLite serializes writes across
 * connections, so two instances cannot claim the same row or drive one
 * profile concurrently even though neither sees the other's memory.
 */
export interface ClaimNextQueuedTurnOptions {
  /** Claim timestamp (ISO) written to `started_at`. */
  now: string;
  /** Resolved instance slug written to `owner_slug` at claim time. */
  instanceSlug: string;
}

/**
 * Claim the next claimable turn, tagging it with this instance.
 * @param database - the queue's database
 * @param options - claim timestamp and claiming instance's slug
 * @returns the claimed row (running, attempts bumped), or null when the DB
 * found nothing claimable (queue drained, profile busy, deferred, or a rival won).
 */
export async function claimNextQueuedTurn(
  database: Kysely<DB> | Transaction<DB>,
  options: ClaimNextQueuedTurnOptions,
): Promise<QueuedTurnRow | null> {
  const claimed = await database
    .updateTable("harness_queue_turns",)
    .set({
      status: HarnessQueueTurnStatus.Running,
      owner_slug: options.instanceSlug,
      started_at: options.now,
      attempts: sql`attempts + 1`,
      next_attempt_at: null,
    },)
    .where("status", "=", HarnessQueueTurnStatus.Queued,)
    .where("id", "=", (eb,) =>
      eb.selectFrom("harness_queue_turns as candidate",)
        .select("candidate.id",)
        .where("candidate.status", "=", HarnessQueueTurnStatus.Queued,)
        .where((eb,) =>
          eb.or([
            eb("candidate.next_attempt_at", "is", null,),
            eb("candidate.next_attempt_at", "<=", options.now,),
          ],)
        )
        .where((eb,) =>
          eb.not(eb.exists(
            eb.selectFrom("harness_queue_turns as active",)
              .select("active.id",)
              .whereRef("active.profile", "=", "candidate.profile",)
              .where("active.status", "=", HarnessQueueTurnStatus.Running,),
          ),)
        )
        .orderBy("candidate.priority", "desc",)
        .orderBy("candidate.created_at", "asc",)
        .orderBy("candidate.id", "asc",)
        .limit(1,),)
    .returningAll()
    .execute();

  return claimed[0] ?? null;
}

/**
 * Mark a finished turn `completed` with the assistant row it produced. The
 * write is conditional on the row still being `running`, so a terminal
 * verdict already on it (a cancel) always wins — a late completion can never
 * resurrect a cancelled turn.
 * @returns 1 when the row moved running → completed, else 0.
 */
export async function completeQueuedTurn(
  database: Kysely<DB>,
  id: string,
  patch: { resultMessageId: string; finishedAt: string },
): Promise<number> {
  const result = await database
    .updateTable("harness_queue_turns",)
    .set({
      status: HarnessQueueTurnStatus.Completed,
      result_message_id: patch.resultMessageId,
      finished_at: patch.finishedAt,
      next_attempt_at: null,
      error_message: null,
    },)
    .where("id", "=", id,)
    .where("status", "=", HarnessQueueTurnStatus.Running,)
    .execute();

  return Number(result[0]?.numUpdatedRows ?? 0,);
}

/**
 * Mark a turn `failed` with the closed refusal vocabulary. Same terminal-wins
 * guard as {@link completeQueuedTurn}: a cancelled row keeps its verdict.
 * @returns 1 when the row moved running → failed, else 0.
 */
export async function failQueuedTurn(
  database: Kysely<DB>,
  id: string,
  patch: { errorCode: HarnessQueueErrorCode; errorMessage: string; finishedAt: string },
): Promise<number> {
  const result = await database
    .updateTable("harness_queue_turns",)
    .set({
      status: HarnessQueueTurnStatus.Failed,
      error_code: patch.errorCode,
      error_message: patch.errorMessage,
      finished_at: patch.finishedAt,
    },)
    .where("id", "=", id,)
    .where("status", "=", HarnessQueueTurnStatus.Running,)
    .execute();

  return Number(result[0]?.numUpdatedRows ?? 0,);
}

/**
 * Defer a running turn for a bounded rate-limit retry.
 * The row becomes queued again, keeps its claim count (attempts), and is not
 * claimable before nextAttemptAt. CAS on `running` so a terminal verdict wins.
 * @param database - queue database
 * @param id - turn id
 * @param patch - retry schedule and observability message
 * @returns 1 when the row moved running → queued, else 0.
 */
export async function deferQueuedTurn(
  database: Kysely<DB>,
  id: string,
  patch: { nextAttemptAt: string; errorMessage: string },
): Promise<number> {
  const result = await database
    .updateTable("harness_queue_turns",)
    .set({
      status: HarnessQueueTurnStatus.Queued,
      owner_slug: null,
      started_at: null,
      finished_at: null,
      next_attempt_at: patch.nextAttemptAt,
      result_message_id: null,
      error_code: null,
      error_message: patch.errorMessage,
    },)
    .where("id", "=", id,)
    .where("status", "=", HarnessQueueTurnStatus.Running,)
    .execute();

  return Number(result[0]?.numUpdatedRows ?? 0,);
}

/**
 * Cancel a turn — only while it is still `queued`: a running turn has a
 * live harness process behind it and no interrupt seam.
 * @returns 1 when the row moved queued → cancelled, else 0.
 */
export async function cancelQueuedTurn(
  database: Kysely<DB>,
  id: string,
  now: string,
): Promise<number> {
  const result = await database
    .updateTable("harness_queue_turns",)
    .set({ status: HarnessQueueTurnStatus.Cancelled, finished_at: now, next_attempt_at: null, },)
    .where("id", "=", id,)
    .where("status", "=", HarnessQueueTurnStatus.Queued,)
    .execute();

  return Number(result[0]?.numUpdatedRows ?? 0,);
}

/**
 * Move a still-`queued` turn to a new priority. CAS on `queued`: a claimed,
 * running or terminal row keeps its recorded verdict and its priority.
 * @returns 1 when the queued row's priority changed, else 0.
 */
export async function setQueuedTurnPriority(
  database: Kysely<DB>,
  id: string,
  priority: number,
): Promise<number> {
  const result = await database
    .updateTable("harness_queue_turns",)
    .set({ priority, },)
    .where("id", "=", id,)
    .where("status", "=", HarnessQueueTurnStatus.Queued,)
    .execute();

  return Number(result[0]?.numUpdatedRows ?? 0,);
}

/** Options for cancelling a running turn this instance can still signal. */
export interface CancelRunningTurnOptions {
  /** The running turn's id. */
  id: string;
  /** ISO timestamp written to `finished_at`. */
  now: string;
  /** Human-readable reason kept in `error_message`; no new error code. */
  reason: string;
}

/**
 * Interrupt a running turn. Status-only: the closed `error_code` vocabulary
 * has no cancelled value, so the reason rides in `error_message`.
 * @returns 1 when the row moved running → cancelled, else 0.
 */
export async function cancelRunningTurn(
  database: Kysely<DB>,
  options: CancelRunningTurnOptions,
): Promise<number> {
  const result = await database
    .updateTable("harness_queue_turns",)
    .set({
      status: HarnessQueueTurnStatus.Cancelled,
      error_message: options.reason,
      finished_at: options.now,
    },)
    .where("id", "=", options.id,)
    .where("status", "=", HarnessQueueTurnStatus.Running,)
    .execute();

  return Number(result[0]?.numUpdatedRows ?? 0,);
}

/**
 * Boot recovery options: the booting instance's identity decides which rows
 * are its own crashed work.
 */
export interface RecoverInterruptedTurnsOptions {
  /** Recovery timestamp (ISO) written to `finished_at`. */
  now: string;
  /** Instance whose orphaned running rows may be failed. */
  instanceSlug: string;
}

/**
 * Boot recovery: fail this instance's `running` rows `interrupted`. A turn
 * owned by another instance is still live there; a pre-105 row has no owner
 * and cannot be attributed, so neither is touched. Provider completion is
 * NOT observable across a restart — no harness session survives it and the
 * turn row has no resumable handle — so rows are failed without asking
 * (TASK-validate-interrupted-work-against-provider-completion-before).
 * @param database - the queue's database
 * @param options - recovery timestamp and booting instance's slug
 * @returns how many rows were failed.
 */
export async function recoverInterruptedTurns(
  database: Kysely<DB>,
  options: RecoverInterruptedTurnsOptions,
): Promise<number> {
  const ids = await listInterruptedTurns(database, { instanceSlug: options.instanceSlug, },);
  if (ids.length === 0) { return 0; }

  const result = await database
    .updateTable("harness_queue_turns",)
    .set({
      status: HarnessQueueTurnStatus.Failed,
      error_code: HarnessQueueErrorCode.Interrupted,
      error_message: "the process died while the turn was running — no harness session survives a restart",
      finished_at: options.now,
    },)
    .where(
      "id",
      "in",
      ids,
    )
    // Re-check running: a turn that finished between select and update is live work.
    .where("status", "=", HarnessQueueTurnStatus.Running,)
    .execute();

  return Number(result[0]?.numUpdatedRows ?? 0,);
}

// The read/list surface (getQueuedTurn, listQueuedTurns + its options,
// MAX_QUEUE_LIMIT, listInterruptedTurns, queueOccupancy) lives in
// ./queue-store-reads and is re-exported here, keeping this module the
// single import point for the store.

export {
  getQueuedTurn,
  listInterruptedTurns,
  listQueuedTurns,
  type ListQueuedTurnsOptions,
  MAX_QUEUE_LIMIT,
  nextQueuedAttemptAt,
  queueOccupancy,
} from "./queue-store-reads";
