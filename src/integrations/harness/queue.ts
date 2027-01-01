// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 680
// Raised from 534: slice-1 interrupt seam + slice-4 run/call recording landed
// in this same cohesive queue lifecycle file (finalize gate fix 2026-12-13).
// Raised from 660: chat-enqueue per-user active-turn cap option.
// Cohesive turn queue: enqueue, claim, dispatch, recover, cancel, interrupt.
// The live-turn interrupt seam (abort + child fan-out + session signal) shares the
// queue's in-flight bookkeeping, so it stays with the lifecycle it interrupts.

/**
 * queue.ts — the harness multi-agent turn queue
 * (TASK-harness-multi-agent-turn-queue).
 *
 * Enqueue a BATCH of per-profile harness turns; a bounded worker pool runs
 * them with at most ONE turn in flight per profile (per-profile
 * serialization — an ACP session is never pipelined) and at most
 * `maxConcurrent` turns in flight overall. Each turn is a full
 * `dispatchHarnessTurn` run: the isolation gate, ToS guard, permission queue
 * and exec-log sit inside the dispatch — the queue never reaches around
 * them: the enqueueing principal is re-presented to the gate at run time,
 * and the gate re-resolves the caller's live role immediately before
 * admission, so a demotion between enqueue and run fails the turn instead
 * of executing the stale role.
 *
 * State is DB rows (`harness_queue_turns`, migrations 100/105), not memory:
 * a crash loses at most this instance's in-flight turn (boot recovery fails
 * only rows tagged with this instance's slug `interrupted`; another instance's
 * running work is left alone) and rows left `queued` are claimed by the next
 * pump. Claims check the profile's in-flight state in the DB, so the map below
 * is only this instance's local concurrency count, not the exclusion itself.
 *
 * Failure semantics: a failed dispatch is TERMINAL except for classified
 * rate-limit failures, which are deferred with bounded adaptive backoff
 * (`next_attempt_at`) according to the urgency policy. `error_code` records
 * the dispatch refusal (the `HarnessDispatchCode` vocabulary plus
 * `interrupted` and `deadline_expired`); non-rate-limit failures never retry —
 * re-enqueue is the operator's explicit retry, and `attempts` counts claims.
 * Cancellation: a queued turn is dropped; a running turn on this instance is
 * cancelled via the queue store (and its live harness session is signalled
 * when one exists). A late dispatch completion never overwrites a cancelled row.
 */
import { type Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { redactRemoteUrl, } from "../../agent/api/remote-redact";
import {
  createInFlightEntry,
  type InFlightEntry,
  interruptEntry,
  registerChild,
} from "../../async/in-flight-registry";
import { appendJobStatus, } from "../../chat/service/job-status";
import { resolveInstanceSlug, } from "../../config/state-dir";
import { HarnessQueueErrorCode, HarnessQueueTurnStatus, } from "../../db/enums";
import { type DB, } from "../../db/schema";
import { type HarnessQueueOccupancy, } from "../../frontend/alpine/admin-harness-schema";
import { isGenerationHeld, } from "../../generation/global-hold";
import { boardQualityScores, } from "../../generation/routing/quality";
import { getChildLogger, type Logger, } from "../../logger";
import { principalKind, } from "../../middleware/principal-kind";
import { loadRankingRows, } from "../../models/ranking-resolver";
import { resolveUserRole, } from "../../users/roles";
import { parseExpiryMs, toDate, } from "../../utils/date";
import { type HarnessAdapterFactory, type HarnessEffortLevel, } from "./adapter-types";
import {
  dispatchHarnessTurn,
  type DispatchHarnessTurnOptions,
  type DispatchHarnessTurnOutcome,
  HarnessDispatchError,
} from "./dispatch";
import {
  cancelQueuedTurn,
  cancelRunningTurn,
  claimNextQueuedTurn,
  completeQueuedTurn,
  deferQueuedTurn,
  failQueuedTurn,
  getQueuedTurn,
  HarnessQueueError,
  type InsertQueuedTurn,
  insertQueuedTurns,
  listQueuedTurns,
  nextQueuedAttemptAt,
  type QueuedTurnRow,
  queueOccupancy,
  recoverInterruptedTurns,
  setQueuedTurnPriority,
} from "./queue-store";
import { type HarnessQueueTurnView, rowToView, } from "./queue-views";
import { classifyHarnessRateLimit, } from "./rate-limit";
import { resolveTurnWorktreeRoot, } from "./repo-access/principal-scope";
import { type HarnessRuntime, } from "./runtime";
import { type AdmissionLease, type SharedAdmissionBudget, sharedAdmissionBudget, } from "./shared-admission-budget";

import { asError, } from "../../utils";

/** Logger; null-safe — the queue composes beside boot. */
const log = (): Logger | null => getChildLogger("harness-queue",);

/** Default whole-queue in-flight cap; per profile it is always exactly 1. */
const DEFAULT_MAX_CONCURRENT = 2;

/**
 * Per-user cap for the chat-surface enqueue: active (`queued` + `running`)
 * turns a member may hold at once. Admin/TUI enqueue stays uncapped; the
 * member route passes this bound into {@link HarnessTurnQueue.enqueue}.
 */
export const MAX_CHAT_ACTIVE_TURNS_PER_USER = 10;

/** Per-urgency bounded retry policy for rate-limit-class failures. */
export interface HarnessQueueRetryPolicy {
  enabled: boolean;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
  respectResetAt: boolean;
  maxTotalWaitMs: number;
}

/** Urgency-keyed rate-limit retry config (priority>0 urgent, ==0 normal, <0 background). */
export interface HarnessQueueRateLimitConfig {
  urgent: HarnessQueueRetryPolicy;
  normal: HarnessQueueRetryPolicy;
  background: HarnessQueueRetryPolicy;
}

/** Disabled retry policy (preserves terminal behavior). */
const NO_RATE_LIMIT_RETRY: HarnessQueueRetryPolicy = {
  enabled: false,
  maxAttempts: 1,
  baseDelayMs: 0,
  maxDelayMs: 0,
  jitterRatio: 0,
  respectResetAt: false,
  maxTotalWaitMs: 0,
};

/** Default rate-limit retry: bounded, rate-limit class only, non-rate-limit unchanged. */
const DEFAULT_RATE_LIMIT: HarnessQueueRateLimitConfig = {
  urgent: {
    enabled: true,
    maxAttempts: 3,
    baseDelayMs: 500,
    maxDelayMs: 5_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 15_000,
  },
  normal: {
    enabled: true,
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 30_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 120_000,
  },
  background: {
    enabled: true,
    maxAttempts: 4,
    baseDelayMs: 2_000,
    maxDelayMs: 120_000,
    jitterRatio: 0.2,
    respectResetAt: true,
    maxTotalWaitMs: 600_000,
  },
};

/** One turn a caller wants the queue to run. */
export interface HarnessQueueTurnSpec {
  /** The admin-configured profile to dispatch to. */
  profile: string;
  /** The prompt the harness works on. */
  prompt: string;
  /**
   * Optional persona persisted with the turn. Its voice is resolved at
   * dispatch time for the enqueueing principal; an unknown or foreign id
   * fails the turn there, never the enqueue.
   */
  personaId?: string;
  /** The chat the turn's rows land in. */
  chatId: string;
  /** The actor the turn's rows are attributed to. */
  actorId: string;
  /** Bare worktree ref, server-resolved to a canonical branch before insert. */
  worktreeRef?: string;
  /** Correlation id for the exec-log line and the rows' idempotency key. */
  turnKey?: string;
  /** Explicit provider/id model override, checked at the route boundary. */
  model?: string;
  /** Reasoning-effort level for the turn; absent = the harness's own default. */
  effort?: HarnessEffortLevel;
  /** Higher values claim first; 0 keeps plain FIFO. */
  priority?: number;
  /** Absolute admission deadline (ISO 8601); an expired turn fails `deadline_expired`. */
  deadline?: string;
}

/** Options for enqueueing one batch. */
export interface EnqueueHarnessTurnBatchOptions {
  /** The enqueueing user (the turn runs under their authority). */
  requestedBy: string;
  /** The enqueueing principal's site role at enqueue time; kept as the audit snapshot. The gate re-resolves the live role at admission. */
  requestedRole: string | null;
  /** The turns to run; at least one. */
  turns: HarnessQueueTurnSpec[];
  /** Batch id; minted when absent (all turns of one enqueue share it). */
  batchId?: string;
  /**
   * Optional cap on active (`queued` + `running`) turns held by `requestedBy`.
   * Checked atomically with the insert; omitted = uncapped.
   */
  maxActiveTurnsPerUser?: number;
}

/** The dispatch seam — production is `dispatchHarnessTurn` itself. */
export type HarnessQueueDispatch = (
  options: DispatchHarnessTurnOptions,
) => Promise<DispatchHarnessTurnOutcome>;

/** Options for createHarnessTurnQueue. */
export interface CreateHarnessTurnQueueOptions {
  /** The database the queue's rows land in. */
  database: Kysely<DB>;
  /** The composed runtime getter; null while the integration is disabled. */
  runtime: () => HarnessRuntime | null;
  /** Dispatch seam override; tests inject a stub, production the real path. */
  dispatch?: HarnessQueueDispatch;
  /** Whole-queue in-flight cap; default {@link DEFAULT_MAX_CONCURRENT}. */
  maxConcurrent?: number;
  /** Bounded rate-limit retry policy; defaults to rate-limit-only bounded retries. */
  rateLimit?: HarnessQueueRateLimitConfig;
  /** Instance slug tagged on claims; resolved from the environment by default. */
  instanceSlug?: string;
  /** Shared admission ceiling; defaults to the process-wide budget. */
  budget?: SharedAdmissionBudget;
  /** Canonical repo root for worktree resolution; the server cwd by default. */
  repoRoot?: string;
  /** Pause gate; defaults to the DB-backed global generation hold. */
  isPaused?: () => Promise<boolean>;
}
export { type HarnessQueueCode, HarnessQueueError, } from "./queue-store";
/** The outcome of a cancel attempt — a Result, not a throw. */
export type HarnessQueueCancelResult =
  | { ok: true }
  | { ok: false; code: "unknown_turn" | "not_cancellable"; reason: string };

/** The outcome of a reprioritise attempt — the same Result shape as cancel. */
export type HarnessQueueReprioritiseResult =
  | { ok: true }
  | { ok: false; code: "unknown_turn" | "not_queued"; reason: string };

/** The queue service: enqueue batches, observe, cancel, drain. */
export interface HarnessTurnQueue {
  /**
   * Insert a batch of turns and start pumping. Returns immediately — the
   * turns run in the background.
   * @throws {HarnessQueueError} `harness_disabled` when no runtime is
   * composed, `generation_paused` while generation is held, `empty_batch` when
   * `turns` is empty, `duplicate_turn_key` when a live turn already carries the
   * same profile and turn key, and `requester_cap_exceeded` when
   * `maxActiveTurnsPerUser` would be exceeded.
   */
  enqueue(options: EnqueueHarnessTurnBatchOptions,): Promise<{ batchId: string; turnIds: string[] }>;
  /**
   * Cancel a queued turn, or interrupt one running on this instance via the
   * harness client's `session/cancel` seam. A finished turn or a turn owned
   * by another instance is refused (`not_cancellable`) with a typed reason;
   * an unknown id reads `unknown_turn`.
   */
  cancel(turnId: string,): Promise<HarnessQueueCancelResult>;
  /**
   * Interrupt a running turn whether or not this instance owns it: signal the
   * live harness session when one is reachable, then record the cancelled
   * verdict. A queued turn is dropped like {@link cancel}. This is the
   * delegated-child hard-stop seam.
   * @param turnId - the queue row
   * @param options - reason kept in `error_message`
   */
  interrupt(turnId: string, options?: { reason?: string },): Promise<HarnessQueueCancelResult>;
  /**
   * Move a still-`queued` turn to a new priority (the claim order honours
   * `priority desc`). A claimed, running or finished turn is refused
   * (`not_queued`); an unknown id reads `unknown_turn`.
   */
  reprioritise(turnId: string, priority: number,): Promise<HarnessQueueReprioritiseResult>;
  /** List turns, newest first, optionally scoped to one batch and one state. */
  listTurns(options?: { batchId?: string; limit?: number; status?: HarnessQueueTurnStatus },): Promise<
    HarnessQueueTurnView[]
  >;
  /** Live read-only occupancy facts; no ceiling policy or scheduling change. */
  occupancy(): Promise<HarnessQueueOccupancy>;
  /**
   * Boot recovery + resume: fail rows left `running` by THIS instance
   * `interrupted`, then pump so `queued` rows resume. Called by init; safe
   * to call again.
   * @returns how many interrupted rows were failed.
   */
  recoverAndPump(): Promise<number>;
  /**
   * Resolves when THIS instance has no claim, run or pump in flight — the
   * drain seam. Instance-scoped: another instance's (or another test's)
   * work never satisfies it.
   */
  idle(): Promise<void>;
}

/**
 * Build the queue service over its store.
 * @param options - database, runtime getter, optional dispatch override + cap
 * @returns the service.
 */
export function createHarnessTurnQueue(options: CreateHarnessTurnQueueOptions,): HarnessTurnQueue {
  const dispatch = options.dispatch ?? dispatchHarnessTurn;
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const rateLimit = options.rateLimit ?? DEFAULT_RATE_LIMIT;
  const instanceSlug = options.instanceSlug ?? resolveInstanceSlug();
  const budget = options.budget ?? sharedAdmissionBudget();
  const isPaused = options.isPaused ?? (() => isGenerationHeld(options.database,));

  let wakeTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeAtMs: number | null = null;

  function scheduleWakeAt(nextAttemptAtMs: number,): void {
    if (wakeAtMs !== null && wakeAtMs <= nextAttemptAtMs) { return; }
    if (wakeTimer) { clearTimeout(wakeTimer,); }
    wakeAtMs = nextAttemptAtMs;
    const delayMs = Math.max(0, nextAttemptAtMs - Date.now(),);
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      wakeAtMs = null;
      detach(pump(), "pump",);
    }, delayMs,);

    (wakeTimer as unknown as { unref?: () => void }).unref?.();
  }

  function retryPolicyFor(priority: number,): HarnessQueueRetryPolicy {
    if (priority > 0) { return rateLimit.urgent ?? NO_RATE_LIMIT_RETRY; }
    if (priority < 0) { return rateLimit.background ?? NO_RATE_LIMIT_RETRY; }
    return rateLimit.normal ?? NO_RATE_LIMIT_RETRY;
  }

  function computeRetryDelayMs(policy: HarnessQueueRetryPolicy, attempts: number,): number {
    const exp = Math.max(0, attempts - 1,);
    const base = Math.min(policy.maxDelayMs, policy.baseDelayMs * (2 ** exp),);
    const jitter = policy.jitterRatio > 0 ? base * policy.jitterRatio * ((Math.random() * 2) - 1) : 0;
    return Math.max(0, Math.round(base + jitter,),);
  }

  /** profile → in-flight turn id: this instance's local concurrency count. */
  const inFlight = new Map<string, string>();
  let pumping = false;
  /** THIS instance's async-work count — never shared across instances. */
  let pending = 0;
  /** Turns whose live harness session was cancelled; their row stays cancelled. */
  const cancelled = new Set<string>();
  /** Waiters this instance's `idle()` parked while its work was in flight. */
  const drained: Array<() => void> = [];
  /** This instance's live turns: abort handle plus the child sessions each owns. */
  const liveTurns = new Map<string, InFlightEntry>();

  /** Count one piece of async work; notify drain waiters when the last ends. */
  function track<T,>(work: Promise<T>,): Promise<T> {
    pending++;
    return work.finally(() => {
      pending--;
      if (pending === 0) {
        for (const notify of drained.splice(0, drained.length,)) { notify(); }
      }
    },);
  }

  /**
   * Fire-and-forget queue work whose rejection is OBSERVED, never discarded:
   * an unobserved rejection would leave the queue silently un-armed.
   */
  function detach(work: Promise<unknown>, what: string,): void {
    void track(work,).catch((error: unknown,) => {
      log()?.error(
        `harness queue ${what} failed`,
        error instanceof Error ? error : new Error(String(error,),),
      );
    },);
  }

  /**
   * Signal the session behind a running row: abort this instance's turn entry
   * (fanning out to its child sessions with per-child isolation), or the
   * shared per-profile connection when the turn runs elsewhere. No reachable
   * adapter is nothing to signal, not a failure.
   */
  async function signalRunningTurn(row: QueuedTurnRow, reason: string,): Promise<HarnessQueueCancelResult> {
    const entry = liveTurns.get(row.id,);
    // A factory-created thread/delegated child is the exact session behind
    // this turn: cancel it (per-child isolated) and nothing else.
    if (entry && entry.children.size > 0) {
      const failures: string[] = [];
      await interruptEntry(entry, reason, (child, error,) => {
        failures.push(`${child.id}: ${asError(error,).message}`,);
      },);

      return failures.length === 0
        ? { ok: true, }
        : { ok: false, code: "not_cancellable", reason: `the harness refused cancel: ${failures.join("; ",)}`, };
    }

    // No child on this turn's entry: it runs on the shared per-profile
    // connection (or the dispatch seam created no adapter at all). No
    // reachable adapter is nothing to signal, not a failure.
    const adapter = options.runtime()?.registry?.connection(row.profile,);
    if (!adapter) { return { ok: true, }; }
    try {
      await adapter.cancel();
      return { ok: true, };
    } catch (error) {
      return { ok: false, code: "not_cancellable", reason: `the harness refused cancel: ${asError(error,).message}`, };
    }
  }

  /** Claim and start every turn the caps admit; re-armed after each finish. */
  async function pump(): Promise<void> {
    if (pumping) { return; }
    pumping = true;
    try {
      if (await isPaused()) { return; }
      while (inFlight.size < maxConcurrent) {
        const lease = budget.tryAcquire();
        if (!lease) { break; }
        let claimed: QueuedTurnRow | null;
        let admittedRole: string | null = null;
        try {
          // Claim and the live-role read share ONE transaction: the role
          // cannot change between the claim and the admission snapshot, and
          // dispatch refuses when the role it sees differs (see admitTurn in
          // dispatch.ts).
          ({ claimed, admittedRole, } = await options.database.transaction().execute(async (trx,) => {
            const row = await claimNextQueuedTurn(trx, {
              now: new Date().toISOString(),
              instanceSlug,
            },);

            return row === null
              ? { claimed: null, admittedRole: null, }
              : { claimed: row, admittedRole: await resolveUserRole(trx, row.requested_by,), };
          },));
        } catch (error) {
          // A failed claim must not strand the slot: the ceiling is process-wide,
          // so a leaked lease would leave the queue permanently unable to pump.
          lease.release();
          throw error;
        }

        if (!claimed) {
          lease.release();
          // No claimable row now; if a deferred row is waiting, wake at its due time.
          const nextAt = await nextQueuedAttemptAt(options.database, new Date().toISOString(),);
          const nextMs = nextAt ? parseExpiryMs(nextAt,) : null;
          if (nextMs !== null) { scheduleWakeAt(nextMs,); }
          break;
        }

        inFlight.set(claimed.profile, claimed.id,);
        detach(runClaimed(claimed, lease, admittedRole,), "turn",);
      }
    } finally {
      pumping = false;
    }
  }

  /**
   * Re-resolve a claimed row's canonical ref with a SERVER principal. The
   * row never carries a path; dispatch re-resolves it again as a check.
   */
  async function worktreeForRow(row: QueuedTurnRow,): Promise<{ worktreeRef?: string; worktreeRoot?: string }> {
    if (!row.worktree_ref) { return {}; }
    const resolution = await resolveTurnWorktreeRoot({
      principal: { kind: principalKind("internal-service",), userId: row.requested_by, },
      worktreeRef: row.worktree_ref,
      repoRoot: options.repoRoot ?? process.cwd(),
    },);

    if (!resolution.ok) {
      throw new HarnessDispatchError(
        "turn_failed",
        `turn worktree refused (${resolution.code}): ${resolution.message}`,
      );
    }

    return { worktreeRef: resolution.branch, worktreeRoot: resolution.root, };
  }

  /** Run one claimed turn; never rethrows — the row records the outcome. */
  async function runClaimed(
    row: QueuedTurnRow,
    lease: AdmissionLease,
    admittedRole: string | null,
  ): Promise<void> {
    let active = true;
    try {
      // An expired deadline never reaches the harness: the turn fails with the
      // named `deadline_expired` code — terminal, like every other queue
      // failure (no retry; re-enqueue is the operator explicit retry).
      const deadlineMs = parseExpiryMs(row.deadline_at,);
      if (deadlineMs !== null && deadlineMs <= Date.now()) {
        const failed = await failQueuedTurn(options.database, row.id, {
          errorCode: HarnessQueueErrorCode.DeadlineExpired,
          errorMessage: `the turn deadline ${row.deadline_at} passed before it was claimed`,
          finishedAt: new Date().toISOString(),
        },);

        if (failed > 0) {
          log()?.warn("harness queued turn expired", {
            turnId: row.id,
            batchId: row.batch_id,
            deadline: row.deadline_at,
          },);
        }

        return;
      }

      const runtime = options.runtime();
      if (!runtime) {
        throw new HarnessQueueError("harness_disabled", "the harness runtime is not composed",);
      }

      // A thread/delegated child is a factory-created adapter the registry
      // never sees. Register it on this turn's in-flight entry so an
      // interrupt reaches the exact session; `active` keeps a late factory
      // resolution from re-registering after the turn settled.
      const entry = createInFlightEntry();
      liveTurns.set(row.id, entry,);
      const factory: HarnessAdapterFactory = async (profile, command, factoryOptions,) => {
        const adapter = await runtime.factory(profile, command, factoryOptions,);
        if (active) {
          registerChild(entry, { id: `harness:${profile}`, kind: "harness-session", cancel: () => adapter.cancel(), },);
        }

        return adapter;
      };

      const turnRuntime = { ...runtime, factory, };

      // `requested_role` is an enqueue-time audit snapshot, never an auth
      // input: the role was read in the same transaction as the claim
      // (`admittedRole`), and dispatch re-reads it under its admission lock,
      // refusing when it changed. A demotion in between fails the turn
      // instead of running at the cleared role.

      const worktree = await worktreeForRow(row,);
      const outcome = await dispatch({
        runtime: turnRuntime,
        ...worktree,
        role: row.requested_role,
        admittedRole,
        userId: row.requested_by,
        profile: row.profile,
        prompt: row.prompt,
        database: options.database,
        chatId: row.chat_id,
        actorId: row.actor_id,
        turnKey: row.turn_key ?? undefined,
        requestedModel: row.requested_model ?? undefined,
        effort: (row.effort ?? undefined) as HarnessEffortLevel | undefined,
        personaId: row.persona_id ?? undefined,
        priority: row.priority,
      },);

      if (cancelled.has(row.id,)) { return; }

      const completed = await completeQueuedTurn(options.database, row.id, {
        resultMessageId: outcome.messageId,
        finishedAt: new Date().toISOString(),
      },);

      // The DB verdict is authoritative: a cancel that landed first keeps the row.
      if (completed === 0) {
        log()?.warn("harness queued turn completion lost to a terminal verdict", {
          turnId: row.id,
          batchId: row.batch_id,
        },);

        return;
      }

      log()?.info("harness queued turn completed", {
        turnId: row.id,
        batchId: row.batch_id,
        profile: row.profile,
      },);
    } catch (error) {
      // Terminal: dispatch codes survive except `auth_required`, which has no
      // queue-row enum value; its actionable message is preserved verbatim.
      const code = error instanceof HarnessDispatchError
        ? error.code === "auth_required"
          ? HarnessQueueErrorCode.TurnFailed
          : error.code
        : error instanceof HarnessQueueError
        ? error.code === "harness_disabled"
          ? HarnessQueueErrorCode.HarnessDisabled
          : HarnessQueueErrorCode.TurnFailed
        : HarnessQueueErrorCode.TurnFailed;

      if (!cancelled.has(row.id,)) {
        // Bounded adaptive retry: only classified rate-limit failures may be
        // deferred. No retry for non-rate-limit failures, proven side effects,
        // cancelled/interrupted/deadline-expired rows, or exhausted budgets.
        const rateLimitHit = classifyHarnessRateLimit(error,);
        const policy = retryPolicyFor(row.priority,);
        const nowMs = Date.now();
        const deadlineMs = parseExpiryMs(row.deadline_at,);
        const attempts = row.attempts;
        const message = redactRemoteUrl(asError(error,).message,);

        let deferred = false;
        if (
          rateLimitHit.retryable &&
          policy.enabled &&
          attempts < policy.maxAttempts &&
          !cancelled.has(row.id,)
        ) {
          let delayMs = computeRetryDelayMs(policy, attempts,);
          if (policy.respectResetAt && rateLimitHit.resetAt) {
            const resetMs = parseExpiryMs(rateLimitHit.resetAt,);
            if (resetMs !== null) { delayMs = Math.max(delayMs, resetMs - nowMs,); }
          }

          const maxTotalWaitMs = policy.maxTotalWaitMs > 0 ? policy.maxTotalWaitMs : Number.POSITIVE_INFINITY;
          const createdMs = parseExpiryMs(row.created_at,);
          const waitedMs = createdMs !== null ? Math.max(0, nowMs - createdMs,) : 0;
          const remainingTotalWaitMs = Math.max(0, maxTotalWaitMs - waitedMs,);
          const deadlineCapMs = deadlineMs !== null ? (deadlineMs - nowMs) : Number.POSITIVE_INFINITY;
          const capMs = Math.min(remainingTotalWaitMs, deadlineCapMs, policy.maxDelayMs,);
          if (delayMs <= capMs && delayMs <= deadlineCapMs) {
            const nextAttemptAtMs = nowMs + delayMs;
            if (deadlineMs === null || nextAttemptAtMs < deadlineMs) {
              const nextAttemptAt = toDate(nextAttemptAtMs,).toISOString();
              const moved = await deferQueuedTurn(options.database, row.id, {
                nextAttemptAt,
                errorMessage: `rate-limited (${rateLimitHit.reason}); retry at ${nextAttemptAt}: ${message}`,
              },);

              if (moved > 0) {
                deferred = true;
                log()?.warn("harness queued turn deferred for rate limit", {
                  turnId: row.id,
                  batchId: row.batch_id,
                  profile: row.profile,
                  reason: rateLimitHit.reason,
                  attempts,
                  maxAttempts: policy.maxAttempts,
                  nextAttemptAt,
                  delayMs,
                },);

                scheduleWakeAt(nextAttemptAtMs,);
              }
            }
          }
        }

        if (!deferred) {
          // Redacted once: this text is persisted on the queue row and logged.
          const failed = await failQueuedTurn(options.database, row.id, {
            errorCode: code,
            errorMessage: message,
            finishedAt: new Date().toISOString(),
          },);

          if (failed === 0) {
            log()?.warn("harness queued turn failure lost to a terminal verdict", {
              turnId: row.id,
              batchId: row.batch_id,
            },);

            return;
          }

          log()?.warn("harness queued turn failed", {
            turnId: row.id,
            batchId: row.batch_id,
            profile: row.profile,
            code,
            error: message,
            rateLimit: rateLimitHit.retryable ? rateLimitHit.reason : undefined,
            attempts,
          },);
        }
      }
    } finally {
      active = false;
      liveTurns.delete(row.id,);
      lease.release();
      inFlight.delete(row.profile,);
      cancelled.delete(row.id,);
      detach(pump(), "pump",);
    }
  }

  return {
    async enqueue(enqueueOptions,) {
      if (!options.runtime()) {
        throw new HarnessQueueError("harness_disabled", "the harness runtime is not composed",);
      }

      if (await isPaused()) {
        throw new HarnessQueueError("generation_paused", "Generation is paused by the operator - try again later",);
      }

      if (enqueueOptions.turns.length === 0) {
        throw new HarnessQueueError("empty_batch", "a batch needs at least one turn",);
      }

      const batchId = enqueueOptions.batchId ?? randomUUID();
      // One timestamp per row, strictly increasing within the batch: created_at
      // is the pump's FIFO order, so equal-second rows would tie-break on the
      // random uuid and shuffle batch order. Millisecond offsets keep the
      // enqueue order — the observable contract — deterministic.
      const baseMs = Date.now();
      const turns: InsertQueuedTurn[] = [];
      for (const [index, spec,] of enqueueOptions.turns.entries()) {
        turns.push({
          id: randomUUID(),
          batchId,
          profile: spec.profile,
          prompt: spec.prompt,
          chatId: spec.chatId,
          actorId: spec.actorId,
          requestedBy: enqueueOptions.requestedBy,
          requestedRole: enqueueOptions.requestedRole,
          worktreeRef: spec.worktreeRef,
          turnKey: spec.turnKey,
          requestedModel: spec.model ?? null,
          effort: spec.effort ?? null,
          priority: spec.priority ?? 0,
          deadlineAt: spec.deadline ?? null,
          personaId: spec.personaId ?? null,
          createdAt: toDate(baseMs + index,).toISOString(),
        },);
      }

      await insertQueuedTurns(options.database, turns, {
        maxActiveTurnsPerUser: enqueueOptions.maxActiveTurnsPerUser,
      },);

      log()?.info("harness batch enqueued", {
        batchId,
        turns: turns.length,
        profiles: [...new Set(turns.map((turn,) => turn.profile),),],
      },);

      detach(pump(), "pump",);

      return { batchId, turnIds: turns.map((turn,) => turn.id), };
    },

    async cancel(turnId,) {
      const row = await getQueuedTurn(options.database, turnId,);
      if (!row) {
        return { ok: false, code: "unknown_turn", reason: `queue turn "${turnId}" is unknown`, };
      }

      if (row.status === HarnessQueueTurnStatus.Queued) {
        const changed = await cancelQueuedTurn(options.database, turnId, new Date().toISOString(),);
        return changed > 0
          ? { ok: true, }
          : { ok: false, code: "not_cancellable", reason: "the turn was already claimed by a pump", };
      }

      if (row.status !== HarnessQueueTurnStatus.Running) {
        return { ok: false, code: "not_cancellable", reason: `the turn is already ${row.status}`, };
      }

      if (![...inFlight.values(),].includes(row.id,)) {
        return { ok: false, code: "not_cancellable", reason: "the running turn belongs to another instance", };
      }

      // The client already speaks `session/cancel`; this is its queue-side
      // seam. The ownership refusal above keeps another instance's turn
      // untouched; a reachable adapter is signalled before the verdict.
      const signalled = await signalRunningTurn(row, "cancelled by caller via ACP session/cancel",);
      if (!signalled.ok) { return signalled; }

      // Mark the turn cancelled BEFORE the terminal write so a completion racing
      // this cancel already sees it; the DB verdict stays authoritative below.
      cancelled.add(row.id,);

      let changed: number;
      try {
        changed = await cancelRunningTurn(options.database, {
          id: row.id,
          now: new Date().toISOString(),
          reason: "cancelled by caller via ACP session/cancel",
        },);
      } catch (error) {
        cancelled.delete(row.id,);
        throw error;
      }

      if (changed === 0) {
        cancelled.delete(row.id,);
        return { ok: false, code: "not_cancellable", reason: "the turn finished before the cancel could be recorded", };
      }

      return { ok: true, };
    },

    async interrupt(turnId, interruptOptions,) {
      const row = await getQueuedTurn(options.database, turnId,);
      if (!row) {
        return { ok: false, code: "unknown_turn", reason: `queue turn "${turnId}" is unknown`, };
      }

      if (row.status === HarnessQueueTurnStatus.Queued) {
        const changed = await cancelQueuedTurn(options.database, turnId, new Date().toISOString(),);
        return changed > 0
          ? { ok: true, }
          : { ok: false, code: "not_cancellable", reason: "the turn was already claimed by a pump", };
      }

      if (row.status !== HarnessQueueTurnStatus.Running) {
        return { ok: false, code: "not_cancellable", reason: `the turn is already ${row.status}`, };
      }

      const reason = interruptOptions?.reason ?? "interrupted by caller";
      // Best effort: a hard stop still records the verdict when no live
      // session is reachable (another instance owns it) or the harness
      // refuses the cancel.
      await signalRunningTurn(row, reason,);

      cancelled.add(row.id,);
      let changed: number;
      try {
        changed = await cancelRunningTurn(options.database, {
          id: row.id,
          now: new Date().toISOString(),
          reason,
        },);
      } catch (error) {
        cancelled.delete(row.id,);
        throw error;
      }

      if (changed === 0) {
        cancelled.delete(row.id,);
        return {
          ok: false,
          code: "not_cancellable",
          reason: "the turn finished before the interrupt could be recorded",
        };
      }

      // Best-effort journal (appendJobStatus never throws): the chat timeline
      // and the harness exec log join on turnId.
      await appendJobStatus({
        database: options.database,
        chatId: row.chat_id,
        jobId: row.id,
        op: "harness",
        state: "failed",
        actorId: row.actor_id,
        step: reason,
        turnId: row.turn_key ?? undefined,
      },);

      return { ok: true, };
    },

    async reprioritise(turnId, priority,) {
      const row = await getQueuedTurn(options.database, turnId,);
      if (!row) {
        return { ok: false, code: "unknown_turn", reason: `queue turn "${turnId}" is unknown`, };
      }

      if (row.status !== HarnessQueueTurnStatus.Queued) {
        return { ok: false, code: "not_queued", reason: `the turn is already ${row.status}`, };
      }

      const changed = await setQueuedTurnPriority(options.database, turnId, priority,);
      return changed > 0
        ? { ok: true, }
        : { ok: false, code: "not_queued", reason: "the turn was already claimed by a pump", };
    },

    async listTurns(listOptions = {},) {
      const rows = await listQueuedTurns(options.database, listOptions,);
      return rows.map(rowToView,);
    },

    async occupancy() {
      return {
        shared: { inUse: budget.inUse, ceiling: budget.ceiling ?? null, },
        byProfile: await queueOccupancy(options.database,),
      };
    },

    async recoverAndPump() {
      const now = new Date().toISOString();
      const interrupted = await recoverInterruptedTurns(options.database, { now, instanceSlug, },);
      if (interrupted > 0) {
        log()?.warn("harness queue recovered interrupted turns", { interrupted, },);
      }

      await pump();
      return interrupted;
    },

    idle() {
      if (pending === 0) { return Promise.resolve(); }
      return new Promise<void>((resolve,) => {
        drained.push(resolve,);
      },);
    },
  };
}

/** The boot-composed queue; null before boot or when the integration is off. */
let queue: HarnessTurnQueue | null = null;

/**
 * Compose the process's turn queue and run crash recovery + the first pump.
 * Called once at boot beside `initHarnessRuntime`, only when the ACP
 * integration is enabled (a disabled integration composes nothing, so the
 * admin surface reads 503 — inert, never auto-anything).
 * @param options - database, runtime getter, optional dispatch override
 */
export function initHarnessTurnQueue(options: CreateHarnessTurnQueueOptions,): void {
  queue = createHarnessTurnQueue(options,);
  const runtime = options.runtime();
  if (runtime) {
    void loadRankingRows(options.database, {
      scope: "global",
      source: "livecodebench",
      preferences: ["coding/pass_at_1",],
    },)
      .then((rows,) => runtime.selector.setBoardScores(boardQualityScores(rows,),))
      .catch((error: unknown,) => {
        log()?.warn("harness board quality scores unavailable", { error: String(error,), },);
      },);
  }

  void queue.recoverAndPump().catch((error,) => {
    // The harness is an optional integration: unlike the core restart-recovery
    // registry, a failed recovery must never block boot with a dead queue —
    // report it and keep serving.
    log()?.error(
      "harness queue boot recovery failed",
      error instanceof Error ? error : undefined,
      // A non-Error rejection still reaches the log; nothing is dropped.
      error instanceof Error ? undefined : { rejection: String(error,), },
    );
  },);
}

/**
 * The process's turn queue, or null when not composed.
 * @returns the shared queue instance.
 */
export function getHarnessTurnQueue(): HarnessTurnQueue | null {
  return queue;
}

/** Reset the composition. Dev/test only. */
export function resetHarnessTurnQueue(): void {
  queue = null;
}
