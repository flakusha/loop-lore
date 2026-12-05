// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * FIFO wait-with-position for over-cap agent worktree spawns. Instead of an
 * instant 429, a waiter enqueues, the HEAD waiter polls the capacity check
 * on an injected sleep seam while later waiters poll their turn, and either
 * the head acquires a slot or the waiter leaves the queue with its actual
 * rank reported — never silently dropped.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { type SharedAdmissionBudget, sharedAdmissionBudget, } from "../../integrations/harness/shared-admission-budget";
import { checkWorktreeCapacity, type SandboxDecision, } from "./sandbox";

/** Default ceiling for one waiter (`waitMs`). */
export const DEFAULT_SLOT_WAIT_MS = 30_000;
/** Default poll interval between capacity checks (`pollMs`). */
export const DEFAULT_SLOT_POLL_MS = 500;

/** Options for {@link WorktreeSlotQueue.waitForWorktreeSlot}. */
export interface WaitWorktreeSlotOptions {
  database: Kysely<DB>;
  tokenId: string;
  /** Capacity probe (default wraps `checkWorktreeCapacity`). */
  check?: (tokenId: string,) => Promise<SandboxDecision>;
  /** Total wait ceiling in ms (default 30s). */
  waitMs?: number;
  /** Poll interval in ms (default 500ms). */
  pollMs?: number;
  /** Injectable timer pause — tests pass a no-op or a gate. */
  sleep?: (ms: number,) => Promise<void>;
  /** Injectable clock; `waitMs` is measured against it. */
  now?: () => number;
  /** Abandoning the wait removes the waiter from the queue. */
  signal?: AbortSignal;
  /** Shared admission ceiling; defaults to the process-wide budget. */
  budget?: SharedAdmissionBudget;
}

/** Discriminated outcome of a slot wait. */
export type WorktreeSlotOutcome =
  | { acquired: true }
  | {
    acquired: false;
    /** 1-based rank in the FIFO at walk-away time (before dequeue). */
    position: number;
    reason: string;
    retryAfterSec: number;
  };

/** Per-process FIFO of waiters plus the poll loop. */
export interface WorktreeSlotQueue {
  waitForWorktreeSlot(options: WaitWorktreeSlotOptions,): Promise<WorktreeSlotOutcome>;
}

interface Waiter {
  tokenId: string;
}

function defaultSleep(ms: number,): Promise<void> {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setTimeout(resolve, ms,);
  return promise;
}

/** Remove a waiter by identity; duplicates of the same tokenId are safe. */
function dequeue(waiters: Waiter[], waiter: Waiter,): void {
  const index = waiters.indexOf(waiter,);
  if (index !== -1) { waiters.splice(index, 1,); }
}

/**
 * One waiter's poll loop. Only the HEAD waiter (`waiters[0]`) probes
 * capacity — later waiters poll their turn and still honor abort and the
 * deadline. The waiter identity is captured so a duplicate `tokenId`
 * enqueue cannot remove the wrong entry.
 * @throws {Error} when the capacity check rejects
 */
async function waitInQueue(
  waiters: Waiter[],
  options: WaitWorktreeSlotOptions,
): Promise<WorktreeSlotOutcome> {
  const check = options.check ??
    ((tokenId: string,) => checkWorktreeCapacity(options.database, tokenId,));

  const waitMs = options.waitMs ?? DEFAULT_SLOT_WAIT_MS;
  const pollMs = options.pollMs ?? DEFAULT_SLOT_POLL_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const budget = options.budget ?? sharedAdmissionBudget();

  const waiter: Waiter = { tokenId: options.tokenId, };
  waiters.push(waiter,);

  const deadline = now() + waitMs;
  const walkAway = (reason: string,): WorktreeSlotOutcome => {
    const position = Math.max(waiters.indexOf(waiter,) + 1, 1,);
    dequeue(waiters, waiter,);
    return {
      acquired: false,
      position,
      reason,
      retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000,),),
    };
  };

  try {
    for (;;) {
      if (options.signal?.aborted) {
        return walkAway("aborted while waiting for a worktree slot",);
      }

      if (waiters[0] === waiter) {
        const decision = await check(options.tokenId,);
        if (decision.allowed) {
          // ponytail: the shared lease is held only through admission; holding
          // it across the spawn needs a release hook in agent/api/worktree.ts.
          const lease = budget.tryAcquire();
          if (lease) {
            lease.release();
            dequeue(waiters, waiter,);
            return { acquired: true, };
          }

          if (now() >= deadline) { return walkAway("shared admission ceiling reached",); }
        }

        if (now() >= deadline) {
          return walkAway(decision.reason ?? "timed out waiting for a worktree slot",);
        }
      } else if (now() >= deadline) {
        return walkAway("timed out waiting for a worktree slot",);
      }

      await sleep(pollMs,);
    }
  } catch (error) {
    dequeue(waiters, waiter,);
    throw error;
  }
}

/**
 * Create an isolated FIFO queue. Route mounts share the module-level
 * {@link worktreeSlotQueue}; tests create their own instance.
 */
export function createWorktreeSlotQueue(): WorktreeSlotQueue {
  const waiters: Waiter[] = [];
  return {
    waitForWorktreeSlot: (options,) => waitInQueue(waiters, options,),
  };
}

/** Process-wide FIFO shared by every agent worktree route mount. */
export const worktreeSlotQueue: WorktreeSlotQueue = createWorktreeSlotQueue();
