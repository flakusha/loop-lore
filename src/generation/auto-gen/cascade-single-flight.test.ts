// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { uid, } from "../../utils";
import { runCascadeSingleFlight, } from "./cascade-single-flight";

/** Deferred control for a fake cascade body. */
function deferred() {
  const { promise, resolve, } = Promise.withResolvers<void>();
  return { promise, resolve, };
}

describe("runCascadeSingleFlight", () => {
  test("two concurrent same-chat triggers execute the cascade body once", async () => {
    const chatId = uid();
    const gate = deferred();
    let runs = 0;

    const first = runCascadeSingleFlight(chatId, 0, async () => {
      runs += 1;
      await gate.promise;
    },);

    // Let the first trigger start its body before firing the second.
    await Promise.resolve();
    const second = runCascadeSingleFlight(chatId, 0, async () => {
      runs += 1;
    },);

    gate.resolve();
    await Promise.all([first, second,],);
    expect(runs,).toBe(1,);
  });

  test("different chats run independently", async () => {
    const chatA = uid();
    const chatB = uid();
    const gateA = deferred();
    const gateB = deferred();
    let runs = 0;

    const first = runCascadeSingleFlight(chatA, 0, async () => {
      runs += 1;
      await gateA.promise;
    },);

    const second = runCascadeSingleFlight(chatB, 0, async () => {
      runs += 1;
      await gateB.promise;
    },);

    await Promise.resolve();
    expect(runs,).toBe(2,);
    gateA.resolve();
    gateB.resolve();
    await Promise.all([first, second,],);
  });

  test("lock releases after completion so a later trigger runs", async () => {
    const chatId = uid();
    let runs = 0;

    await runCascadeSingleFlight(chatId, 0, async () => {
      runs += 1;
    },);

    await runCascadeSingleFlight(chatId, 0, async () => {
      runs += 1;
    },);

    expect(runs,).toBe(2,);
  });

  test("lock releases when the cascade body rejects", async () => {
    const chatId = uid();
    await expect(
      runCascadeSingleFlight(chatId, 0, async () => {
        throw new Error("boom",);
      },),
    ).rejects.toThrow("boom",);

    let ran = false;
    await runCascadeSingleFlight(chatId, 0, async () => {
      ran = true;
    },);

    expect(ran,).toBe(true,);
  });

  test("deeper-depth chain continuation supersedes the active lock", async () => {
    const chatId = uid();
    const parentGate = deferred();
    const chainGate = deferred();
    const order: string[] = [];
    let chain!: Promise<void>;

    const parent = runCascadeSingleFlight(chatId, 0, async () => {
      order.push("parent-start",);
      // The chained continuation fires from inside the active cascade's
      // generation while the parent cascade is still awaited.
      chain = runCascadeSingleFlight(chatId, 1, async () => {
        order.push("chain-start",);
        await chainGate.promise;
        order.push("chain-end",);
      },);

      await Promise.resolve();
      // Duplicate of the chain depth coalesces into the chain, not the parent.
      const duplicate = runCascadeSingleFlight(chatId, 1, async () => {
        order.push("duplicate",);
      },);

      expect(duplicate,).toBe(chain,);
      chainGate.resolve();
      await chain;
      await parentGate.promise;
      order.push("parent-end",);
    },);

    // Parent finally must not clear the superseded chain's lock.
    parentGate.resolve();
    await parent;

    expect(order,).toEqual(["parent-start", "chain-start", "chain-end", "parent-end",],);

    // Once the chain finishes, the chat lock is free again.
    let ranAfter = false;
    await runCascadeSingleFlight(chatId, 0, async () => {
      ranAfter = true;
    },);

    expect(ranAfter,).toBe(true,);
  });
});
