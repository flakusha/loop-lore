// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounds tests for the per-local-box serial video dispatch gate: queue-wait
 * ceiling (429 without running, default value) and FIFO dispatch on release.
 *
 * Synchronization is deterministic: every wait is on a real signal (a
 * deferred) — never a guessed wall-clock duration.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { HonkboxQueueDecision, } from "../integrations/honkbox/capabilities";
import {
  __resetVideoPreDispatchHookForTests,
  dispatchThroughVideoGate,
  VIDEO_QUEUE_WAIT_MS,
  VideoQueueWaitError,
} from "./video-dispatch-gate";

/** Disposer that puts the shared hook back the way this file found it. */
let restorePreDispatchHook: (() => void) | undefined;

beforeEach(() => {
  restorePreDispatchHook = __resetVideoPreDispatchHookForTests();
},);

afterEach(() => {
  restorePreDispatchHook?.();
  restorePreDispatchHook = undefined;
},);

/** Deferred gate for overlap assertions. */
function deferred(): { promise: Promise<void>; release: () => void } {
  const { promise, resolve, } = Promise.withResolvers<void>();
  return { promise, release: resolve, };
}

describe("video dispatch gate — bounds", () => {
  test("queued job dispatches when the slot releases (FIFO)", async () => {
    const order: string[] = [];
    const first = deferred();
    const one = dispatchThroughVideoGate({
      providers: [{ localBox: "box-a", },],
      run: async () => {
        await first.promise;
        order.push("one",);
      },
    },);

    const twoRan = dispatchThroughVideoGate({
      providers: [{ localBox: "box-a", },],
      run: async () => {
        order.push("two",);
      },
    },);

    first.release();
    await one;
    await twoRan;
    expect(order,).toEqual(["one", "two",],);
  });

  test("waiter past the queue-wait ceiling fails 429 without running", async () => {
    const first = deferred();
    const one = dispatchThroughVideoGate({
      providers: [{ localBox: "box-a", },],
      queueWaitMs: 1_000,
      run: () => first.promise,
    },);

    // The waiter's prefix is synchronous up to its slot await, so it parks
    // before this line returns — no sleep needed before moving the clock.
    let now = 0;
    let ran = false;
    const twoRan = dispatchThroughVideoGate({
      providers: [{ localBox: "box-a", },],
      queueWaitMs: 50,
      now: () => now,
      run: async () => {
        ran = true;
      },
    },);

    now = 51;
    first.release();
    await one;
    const error = await twoRan.then(
      () => null,
      (failure: unknown,) => failure as Error & { status: number },
    );

    expect(ran,).toBe(false,);
    expect(error?.status,).toBe(429,);
  });

  test("queue-wait ceiling defaults to VIDEO_QUEUE_WAIT_MS", () => {
    expect(VIDEO_QUEUE_WAIT_MS,).toBe(300_000,);
  });

  test("onAdmitted fires after the queue, just before run", async () => {
    const first = deferred();
    const events: string[] = [];
    const one = dispatchThroughVideoGate({
      providers: [{ localBox: "box-b", },],
      onAdmitted: () => {
        events.push("admitted",);
      },
      run: async () => {
        await first.promise;
        events.push("run-one",);
      },
    },);

    let twoRan = false;
    const two = dispatchThroughVideoGate({
      providers: [{ localBox: "box-b", },],
      onAdmitted: () => {
        events.push("admitted-2",);
      },
      run: async () => {
        twoRan = true;
        events.push("run-two",);
      },
    },);

    // Let both dispatches reach their slot awaits, then check.
    await new Promise((resolve,) => setTimeout(resolve, 0,));

    // The queued job is not admitted while the box is busy.
    expect(events,).toEqual(["admitted",],);

    first.release();
    await one;
    await two;
    expect(twoRan,).toBe(true,);
    expect(events,).toEqual(["admitted", "run-one", "admitted-2", "run-two",],);
  });

  test("a honkbox retry-after verdict denies before enqueueing", async () => {
    const decision: HonkboxQueueDecision = {
      action: "deny",
      reason: "retry-after",
      waitMs: 0,
      retryAfterMs: 5_000,
    };

    let ran = false;
    const failure = await dispatchThroughVideoGate({
      providers: [{ localBox: "box-a", },],
      queueDecision: decision,
      run: async () => {
        ran = true;
      },
    },).then(() => null, (error: unknown,) => error as VideoQueueWaitError,);

    expect(failure,).toBeInstanceOf(VideoQueueWaitError,);
    expect(failure?.status,).toBe(429,);
    expect(failure?.reason,).toBe("retry-after",);
    expect(failure?.retryAfterMs,).toBe(5_000,);
    expect(ran,).toBe(false,);

    // A denial must not leave a tail that blocks the next render on the box.
    let nextRan = false;
    await dispatchThroughVideoGate({
      providers: [{ localBox: "box-a", },],
      run: async () => {
        nextRan = true;
      },
    },);

    expect(nextRan,).toBe(true,);
  });

  test("a probed wait narrows the queue-wait ceiling", async () => {
    const first = deferred();
    const one = dispatchThroughVideoGate({
      providers: [{ localBox: "box-b", },],
      run: () => first.promise,
    },);

    let now = 0;
    let ran = false;
    const wait = dispatchThroughVideoGate({
      providers: [{ localBox: "box-b", },],
      queueWaitMs: 10_000,
      queueDecision: { action: "wait", reason: "queue-wait", waitMs: 10, retryAfterMs: 0, },
      now: () => now,
      run: async () => {
        ran = true;
      },
    },);

    now = 11;
    first.release();
    await one;
    const failure = await wait.then(() => null, (error: unknown,) => error as VideoQueueWaitError,);

    expect(ran,).toBe(false,);
    expect(failure?.status,).toBe(429,);
    expect(failure?.reason,).toBe("queue-wait",);
  });

  test("external providers bypass honkbox queue admission", async () => {
    let ran = false;
    await dispatchThroughVideoGate({
      providers: [{},],
      queueDecision: { action: "deny", reason: "retry-after", waitMs: 0, retryAfterMs: 5_000, },
      run: async () => {
        ran = true;
      },
    },);

    expect(ran,).toBe(true,);
  });
});
