// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the R32 per-chat single-flight guard over group cascade chains.
 *
 * Uses deferred promises (no wall-clock waits) and a unique chat id per test
 * so the module-scoped map cannot leak state between tests.
 */
import { describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { createLogger, } from "../../logger";
import { isCascadeActive, runWithCascadeLock, } from "./cascade-lock";

createLogger({ level: "error", },);

const newChatId = (): string => `cascade-lock-test-${randomUUID()}`;

describe("cascade lock (group cascade single-flight)", () => {
  test("skips a concurrent top-level trigger while the first chain is active", async () => {
    const chatId = newChatId();
    const gate = Promise.withResolvers<void>();
    const calls: string[] = [];

    const first = runWithCascadeLock({
      chatId,
      depth: 0,
      fn: async () => {
        calls.push("first",);
        await gate.promise;
      },
    },);

    const duplicate = await runWithCascadeLock({
      chatId,
      depth: 0,
      fn: async () => {
        calls.push("duplicate",);
      },
    },);

    expect(duplicate,).toBe(false,);
    expect(calls,).toEqual(["first",],);
    expect(isCascadeActive(chatId,),).toBe(true,);

    gate.resolve();
    await expect(first,).resolves.toBe(true,);
    expect(calls,).toEqual(["first",],);
    expect(isCascadeActive(chatId,),).toBe(false,);
  });

  test("runs a top-level trigger again after the previous chain completes", async () => {
    const chatId = newChatId();
    let runs = 0;
    const fn = async (): Promise<void> => {
      runs += 1;
    };

    await expect(runWithCascadeLock({ chatId, depth: 0, fn, },),).resolves.toBe(true,);
    await expect(runWithCascadeLock({ chatId, depth: 0, fn, },),).resolves.toBe(true,);

    expect(runs,).toBe(2,);
    expect(isCascadeActive(chatId,),).toBe(false,);
  });

  test("allows nested depth>0 triggers while active and keeps the lock until they settle", async () => {
    const chatId = newChatId();
    const topGate = Promise.withResolvers<void>();
    const nestedGate = Promise.withResolvers<void>();
    let nestedRuns = 0;

    const top = runWithCascadeLock({
      chatId,
      depth: 0,
      fn: async () => {
        await topGate.promise;
      },
    },);

    const nested = runWithCascadeLock({
      chatId,
      depth: 1,
      fn: async () => {
        nestedRuns += 1;
        await nestedGate.promise;
      },
    },);

    // Nested trigger runs immediately instead of being skipped.
    expect(nestedRuns,).toBe(1,);

    // The top-level frame finishes, but the nested trigger keeps the chain
    // active until it settles (fire-and-forget post-store recursion).
    topGate.resolve();
    await expect(top,).resolves.toBe(true,);
    expect(isCascadeActive(chatId,),).toBe(true,);
    await expect(
      runWithCascadeLock({ chatId, depth: 0, fn: async () => {}, },),
    ).resolves.toBe(false,);

    nestedGate.resolve();
    await expect(nested,).resolves.toBe(true,);
    expect(isCascadeActive(chatId,),).toBe(false,);
  });

  test("releases the lock when the cascade throws", async () => {
    const chatId = newChatId();

    await expect(
      runWithCascadeLock({
        chatId,
        depth: 0,
        fn: async () => {
          throw new Error("cascade exploded",);
        },
      },),
    ).rejects.toThrow("cascade exploded",);

    expect(isCascadeActive(chatId,),).toBe(false,);

    await expect(
      runWithCascadeLock({ chatId, depth: 0, fn: async () => {}, },),
    ).resolves.toBe(true,);
  });

  test("keeps separate chains for different chats", async () => {
    const chatA = newChatId();
    const chatB = newChatId();
    const gateA = Promise.withResolvers<void>();
    const runs: string[] = [];

    const firstA = runWithCascadeLock({
      chatId: chatA,
      depth: 0,
      fn: async () => {
        runs.push("A",);
        await gateA.promise;
      },
    },);

    const firstB = runWithCascadeLock({
      chatId: chatB,
      depth: 0,
      fn: async () => {
        runs.push("B",);
      },
    },);

    await expect(firstB,).resolves.toBe(true,);
    expect(runs,).toEqual(["A", "B",],);
    expect(isCascadeActive(chatA,),).toBe(true,);
    expect(isCascadeActive(chatB,),).toBe(false,);

    gateA.resolve();
    await expect(firstA,).resolves.toBe(true,);
    expect(isCascadeActive(chatA,),).toBe(false,);
  });
});
