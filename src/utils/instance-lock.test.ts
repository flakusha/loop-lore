// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, vi, } from "bun:test";
import { createInstanceLock, } from "./instance-lock";

describe("createInstanceLock", () => {
  test("serializes tasks sharing a key", async () => {
    const lock = createInstanceLock();
    const order: string[] = [];
    const first = lock.withLock("a", async () => {
      order.push("first-start",);
      await Bun.sleep(5,);
      order.push("first-end",);
      return 1;
    },);

    const second = lock.withLock("a", async () => {
      order.push("second-start",);
      return 2;
    },);

    expect(await first,).toBe(1,);
    expect(await second,).toBe(2,);
    expect(order,).toEqual(["first-start", "first-end", "second-start",],);
  });

  test("runs different keys concurrently", async () => {
    const lock = createInstanceLock();
    let running = 0;
    let peak = 0;
    const task = async () => {
      running++;
      peak = Math.max(peak, running,);
      await Bun.sleep(5,);
      running--;
    };

    await Promise.all([lock.withLock("a", task,), lock.withLock("b", task,),],);
    expect(peak,).toBe(2,);
  });

  test("releases the queue when the task throws", async () => {
    const lock = createInstanceLock();
    await expect(lock.withLock("a", async () => {
      throw new Error("boom",);
    },),).rejects.toThrow("boom",);

    expect(await lock.withLock("a", async () => "ok",),).toBe("ok",);
  });

  test("reset drops queued tails", async () => {
    const lock = createInstanceLock();
    const pending = lock.withLock("a", async () => "first",);
    lock.reset();
    expect(await pending,).toBe("first",);
    expect(await lock.withLock("a", async () => "second",),).toBe("second",);
  });
});

describe("createInstanceLock timeout and abort", () => {
  test("rejects the caller on timeout but keeps the lock until the task settles", async () => {
    vi.useFakeTimers();
    try {
      const lock = createInstanceLock();
      const gate = Promise.withResolvers<void>();
      const events: string[] = [];
      const slow = lock.withLock("a", async () => {
        await gate.promise;
        events.push("slow-settled",);
        return "slow";
      }, 10,);

      // Let the task start so its timeout is registered before advancing.
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(10,);
      await expect(slow,).rejects.toThrow(/timed out/,);

      const second = lock.withLock("a", () => {
        events.push("second-start",);
        return Promise.resolve("ok",);
      },);

      await Promise.resolve();
      await Promise.resolve();
      expect(events,).toEqual([],);

      gate.resolve();
      expect(await second,).toBe("ok",);
      expect(events,).toEqual(["slow-settled", "second-start",],);
    } finally {
      vi.useRealTimers();
    }
  });

  test("keeps the lock after an abort until the task settles", async () => {
    const lock = createInstanceLock();
    const controller = new AbortController();
    const gate = Promise.withResolvers<void>();
    const events: string[] = [];
    const slow = lock.withLock("a", async () => {
      await gate.promise;
      events.push("slow-settled",);
      return "slow";
    }, controller.signal,);

    // Let the task start so the abort listener is registered.
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await expect(slow,).rejects.toThrow(/aborted/,);

    const second = lock.withLock("a", () => {
      events.push("second-start",);
      return Promise.resolve("ok",);
    },);

    await Promise.resolve();
    await Promise.resolve();
    expect(events,).toEqual([],);

    gate.resolve();
    expect(await second,).toBe("ok",);
    expect(events,).toEqual(["slow-settled", "second-start",],);
  });

  test("waits indefinitely by default", async () => {
    vi.useFakeTimers();
    try {
      const lock = createInstanceLock();
      const gate = Promise.withResolvers<void>();
      let settled = false;
      const task = lock.withLock("a", async () => {
        await gate.promise;
        return "ok";
      },).finally(() => {
        settled = true;
      },);

      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(60_000,);
      await Promise.resolve();
      expect(settled,).toBe(false,);

      gate.resolve();
      expect(await task,).toBe("ok",);
    } finally {
      vi.useRealTimers();
    }
  });
});
