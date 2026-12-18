// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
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

describe("createInstanceLock timeout", () => {
  test("rejects on timeout and releases the lock for subsequent tasks", async () => {
    const lock = createInstanceLock();
    await expect(lock.withLock("a", async () => {
      await Bun.sleep(10_000,);
      return "never";
    }, 20,),).rejects.toThrow(/timed out/,);

    expect(await lock.withLock("a", async () => "ok",),).toBe("ok",);
  });

  test("aborts on signal", async () => {
    const lock = createInstanceLock();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10,);
    await expect(lock.withLock("a", async () => {
      await Bun.sleep(10_000,);
      return "never";
    }, controller.signal,),).rejects.toThrow(/aborted/,);
  });
});
