// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Worktree slot queue tests — FIFO positions, timeout and abort paths, all
 * on injected no-op sleeps (zero real timers).
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AgentTokenScope, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createSharedAdmissionBudget, } from "../../integrations/harness/shared-admission-budget";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { mintAgentToken, } from "./auth";
import {
  createWorktreeSlotQueue,
  DEFAULT_SLOT_POLL_MS,
  DEFAULT_SLOT_WAIT_MS,
  type WorktreeSlotOutcome,
  worktreeSlotQueue,
} from "./queue";

const NOOP_SLEEP = async () => {};

function denied(reason = "global worktree limit reached",): { allowed: false; reason: string } {
  return { allowed: false, reason, };
}

describe("worktreeSlotQueue", () => {
  test("four waiters acquire free capacity and leave the queue empty", async () => {
    const queue = createWorktreeSlotQueue();
    let calls = 0;
    const check = async (): Promise<{ allowed: true }> => {
      calls += 1;
      return { allowed: true, };
    };

    const outcomes = await Promise.all(
      Array.from({ length: 4, }, () =>
        queue.waitForWorktreeSlot({
          database: {} as Kysely<DB>,
          tokenId: "token-a",
          check,
          sleep: NOOP_SLEEP,
        },),),
    );

    expect(outcomes,).toHaveLength(4,);
    for (const outcome of outcomes) { expect(outcome.acquired,).toBe(true,); }
    expect(calls,).toBe(4,);

    // The queue drained: the next waiter joins at position 1.
    const fifth = await queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-a",
      check: async () => denied(),
      waitMs: 0,
      sleep: NOOP_SLEEP,
    },);

    expect(fifth,).toEqual({
      acquired: false,
      position: 1,
      reason: "global worktree limit reached",
      retryAfterSec: 1,
    },);
  });

  test("refuses a slot while the shared ceiling is held elsewhere", async () => {
    const queue = createWorktreeSlotQueue();
    const budget = createSharedAdmissionBudget(1,);
    const held = budget.tryAcquire();
    const wait = (): Promise<WorktreeSlotOutcome> =>
      queue.waitForWorktreeSlot({
        database: {} as Kysely<DB>,
        tokenId: "token-a",
        check: async () => ({ allowed: true, }),
        waitMs: 0,
        sleep: NOOP_SLEEP,
        budget,
      },);

    expect(await wait(),).toEqual({
      acquired: false,
      position: 1,
      reason: "shared admission ceiling reached",
      retryAfterSec: 1,
    },);

    held?.release();
    expect(await wait(),).toEqual({ acquired: true, },);
  });

  test("over-cap waiters queue in FIFO order and acquire in join order", async () => {
    const queue = createWorktreeSlotQueue();
    let capacityFree = false;
    const check = async (): Promise<{ allowed: boolean; reason?: string }> =>
      capacityFree ? { allowed: true, } : denied();

    const resolvedOrder: string[] = [];
    const track = (label: string, pending: Promise<WorktreeSlotOutcome>,): Promise<void> =>
      pending.then(() => {
        resolvedOrder.push(label,);
      },);

    const first = track(
      "first",
      queue.waitForWorktreeSlot({
        database: {} as Kysely<DB>,
        tokenId: "token-a",
        check,
        waitMs: 60_000,
        sleep: NOOP_SLEEP,
      },),
    );

    const second = track(
      "second",
      queue.waitForWorktreeSlot({
        database: {} as Kysely<DB>,
        tokenId: "token-b",
        check,
        waitMs: 60_000,
        sleep: NOOP_SLEEP,
      },),
    );

    const third = await queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-c",
      check,
      waitMs: 0,
      sleep: NOOP_SLEEP,
    },);

    expect(third,).toMatchObject({ acquired: false, position: 3, },);

    capacityFree = true;
    await Promise.all([first, second,],);
    expect(resolvedOrder,).toEqual(["first", "second",],);

    // Both drained: the next waiter joins at position 1 again.
    const next = await queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-d",
      check: async () => denied(),
      waitMs: 0,
      sleep: NOOP_SLEEP,
    },);

    expect(next,).toMatchObject({ acquired: false, position: 1, },);
  });

  test("two concurrent waiters hold positions 1 and 2 until they walk away", async () => {
    const queue = createWorktreeSlotQueue();
    const check = async () => denied("per-token worktree limit reached",);

    const firstController = new AbortController();
    const first = queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-a",
      check,
      waitMs: 60_000,
      sleep: NOOP_SLEEP,
      signal: firstController.signal,
    },);

    const secondController = new AbortController();
    const second = queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-b",
      check,
      waitMs: 60_000,
      sleep: NOOP_SLEEP,
      signal: secondController.signal,
    },);

    firstController.abort();
    secondController.abort();
    const firstOutcome = await first;
    const secondOutcome = await second;

    expect(firstOutcome,).toMatchObject({
      acquired: false,
      position: 1,
      reason: "aborted while waiting for a worktree slot",
    },);

    expect(secondOutcome,).toMatchObject({ acquired: false, position: 2, },);
  });

  test("abort releases the slot so later positions shrink and no stale entry stays", async () => {
    const queue = createWorktreeSlotQueue();
    const check = async () => denied();

    const abortFirst = new AbortController();
    const first = queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-a",
      check,
      waitMs: 60_000,
      sleep: NOOP_SLEEP,
      signal: abortFirst.signal,
    },);

    const abortSecond = new AbortController();
    const second = queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-b",
      check,
      waitMs: 60_000,
      sleep: NOOP_SLEEP,
      signal: abortSecond.signal,
    },);

    abortFirst.abort();
    const aborted = await first;
    expect(aborted,).toMatchObject({
      acquired: false,
      position: 1,
      reason: "aborted while waiting for a worktree slot",
    },);

    // A left the queue, so the queued B is the only entry: a new waiter is 2nd.
    const third = await queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-c",
      check,
      waitMs: 0,
      sleep: NOOP_SLEEP,
    },);

    expect(third,).toMatchObject({ acquired: false, position: 2, },);

    abortSecond.abort();
    const timedOut = await second;
    // Position is the rank at walk-away time: only B remains in the queue.
    expect(timedOut,).toMatchObject({
      acquired: false,
      position: 1,
      reason: "aborted while waiting for a worktree slot",
    },);

    // B also left: the queue is empty again.
    const next = await queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-d",
      check: async () => denied(),
      waitMs: 0,
      sleep: NOOP_SLEEP,
    },);

    expect(next,).toMatchObject({ acquired: false, position: 1, },);
  });

  test("a rejected capacity check propagates and leaves no stale entry", async () => {
    const queue = createWorktreeSlotQueue();
    const boom = new Error("capacity probe failed",);
    await expect(queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-a",
      check: async () => {
        throw boom;
      },
      waitMs: 60_000,
      sleep: NOOP_SLEEP,
    },),).rejects.toBe(boom,);

    const next = await queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-b",
      check: async () => denied(),
      waitMs: 0,
      sleep: NOOP_SLEEP,
    },);

    expect(next,).toMatchObject({ acquired: false, position: 1, },);
  });
});

describe("worktreeSlotQueue default capacity check", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    createLogger({ level: "error", },);
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  async function tokenWithWorktrees(count: number,): Promise<string> {
    const tokenId = crypto.randomUUID();
    const { hash, expiresAt, } = mintAgentToken();
    await db.insertInto("agent_tokens",).values({
      id: tokenId,
      token_hash: hash,
      scope: AgentTokenScope.Worktree,
      expires_at: expiresAt,
    },).execute();

    for (let i = 0; i < count; i++) {
      const id = crypto.randomUUID();
      await db.insertInto("rsi_agent_worktrees",).values({
        id,
        token_id: tokenId,
        branch: `agent/${id.slice(0, 8,)}`,
        path: `/tmp/agent-${id}`,
      },).execute();
    }

    return tokenId;
  }

  test("free capacity acquires through checkWorktreeCapacity", async () => {
    const queue = createWorktreeSlotQueue();
    const tokenId = await tokenWithWorktrees(4,);

    const outcome = await queue.waitForWorktreeSlot({
      database: db,
      tokenId,
      waitMs: 0,
    },);

    expect(outcome,).toEqual({ acquired: true, },);
  });

  test("a token at its per-token cap times out with the cap reason", async () => {
    const queue = createWorktreeSlotQueue();
    const tokenId = await tokenWithWorktrees(5,);

    const outcome = await queue.waitForWorktreeSlot({
      database: db,
      tokenId,
      waitMs: 0,
    },);

    expect(outcome,).toMatchObject({
      acquired: false,
      position: 1,
      reason: "per-token worktree limit reached",
      retryAfterSec: 1,
    },);
  });
});

describe("worktreeSlotQueue module surface", () => {
  test("default timings and the shared singleton are exported", () => {
    expect(DEFAULT_SLOT_WAIT_MS,).toBe(30_000,);
    expect(DEFAULT_SLOT_POLL_MS,).toBe(500,);
    expect(typeof worktreeSlotQueue.waitForWorktreeSlot,).toBe("function",);
  });
});

describe("worktreeSlotQueue FIFO discipline", () => {
  /** Each poll parks on a gate the test resolves in order. */
  function gateSleep(): { sleep: (ms: number,) => Promise<void>; releaseAll: () => void; pending: () => number } {
    const resolvers: Array<() => void> = [];
    return {
      sleep: async () => {
        await new Promise<void>((resolve,) => {
          resolvers.push(resolve,);
        },);
      },
      releaseAll: () => {
        for (const resolve of resolvers.splice(0,)) { resolve(); }
      },
      pending: () => resolvers.length,
    };
  }

  const tick = async (): Promise<void> => {
    await new Promise<void>((resolve,) => setTimeout(resolve, 0,));
  };

  test("with capacity for one, the first-enqueued waiter acquires before the second", async () => {
    const queue = createWorktreeSlotQueue();
    const { sleep, releaseAll, pending, } = gateSleep();
    let allowed = false;
    let probes = 0;
    const check = async (): Promise<{ allowed: boolean; reason?: string }> => {
      probes += 1;
      return allowed ? { allowed: true, } : denied();
    };

    const order: string[] = [];
    const firstController = new AbortController();
    const secondController = new AbortController();

    const first = queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-a",
      check,
      waitMs: 60_000,
      sleep,
      now: () => 1_000_000,
      signal: firstController.signal,
    },).then((outcome,) => {
      order.push("first",);
      return outcome;
    },);

    const second = queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-b",
      check,
      waitMs: 60_000,
      sleep,
      now: () => 1_000_000,
      signal: secondController.signal,
    },).then((outcome,) => {
      order.push("second",);
      return outcome;
    },);

    await tick();
    await tick();
    // Both parked in their first poll; neither acquired, only the head probed.
    expect(order,).toEqual([],);
    expect(pending(),).toBe(2,);
    expect(probes,).toBe(1,);

    allowed = true;
    releaseAll();
    const firstOutcome = await first;
    expect(firstOutcome,).toEqual({ acquired: true, },);
    expect(order,).toEqual(["first",],);

    // The second waiter has not acquired at this point.
    expect(order,).toEqual(["first",],);

    allowed = false;
    releaseAll();
    await tick();
    secondController.abort();
    releaseAll();
    const secondOutcome = await second;
    expect(secondOutcome,).toMatchObject({ acquired: false, position: 1, },);
  });

  test("a waiter behind the head walks away with position 2; the next one behind nothing is 1", async () => {
    const queue = createWorktreeSlotQueue();
    const check = async () => denied();

    const headController = new AbortController();
    const head = queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-a",
      check,
      waitMs: 60_000,
      sleep: async () => {},
      now: () => 1_000_000,
      signal: headController.signal,
    },);

    // Non-head waiter with an already-elapsed deadline times out generically.
    const behind = await queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-b",
      check,
      waitMs: 0,
      sleep: async () => {},
      now: () => 1_000_000,
    },);

    expect(behind,).toEqual({
      acquired: false,
      position: 2,
      reason: "timed out waiting for a worktree slot",
      retryAfterSec: 1,
    },);

    headController.abort();
    const headOutcome = await head;
    expect(headOutcome,).toMatchObject({
      acquired: false,
      position: 1,
      reason: "aborted while waiting for a worktree slot",
    },);

    // The queue is empty: the next not-acquired waiter reports position 1.
    const next = await queue.waitForWorktreeSlot({
      database: {} as Kysely<DB>,
      tokenId: "token-c",
      check,
      waitMs: 0,
      sleep: async () => {},
      now: () => 1_000_000,
    },);

    expect(next,).toMatchObject({ acquired: false, position: 1, },);
  });
});
