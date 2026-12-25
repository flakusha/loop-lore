// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  type CancellableChild,
  createInFlightEntry,
  interruptEntry,
  registerChild,
} from "./in-flight-registry";

function child(id: string, cancel: CancellableChild["cancel"] = () => {},): CancellableChild {
  return { id, kind: "test", cancel, };
}

describe("in-flight-registry", () => {
  test("creates independent entries with a live abort controller and no children", () => {
    const a = createInFlightEntry();
    const b = createInFlightEntry();
    expect(a.abortController,).not.toBe(b.abortController,);
    expect(a.abortController.signal.aborted,).toBe(false,);
    expect(a.children.size,).toBe(0,);
  });

  test("registerChild unregisters only the exact child identity", () => {
    const entry = createInFlightEntry();
    const first = child("same",);
    const unregisterFirst = registerChild(entry, first,);
    expect(entry.children.get("same",),).toBe(first,);

    const second = child("same",);
    registerChild(entry, second,);
    unregisterFirst();
    expect(entry.children.get("same",),).toBe(second,);

    unregisterFirst();
    expect(entry.children.get("same",),).toBe(second,);
  });

  test("interruptEntry aborts with the reason and cancels every child", async () => {
    const entry = createInFlightEntry();
    const cancelled: string[] = [];
    registerChild(
      entry,
      child("a", () => {
        cancelled.push("a",);
      },),
    );

    registerChild(
      entry,
      child("b", () => {
        cancelled.push("b",);
      },),
    );

    const reason = { why: "test-cancel", };
    await interruptEntry(entry, reason,);
    expect(entry.abortController.signal.aborted,).toBe(true,);
    expect(entry.abortController.signal.reason,).toBe(reason,);
    expect([...cancelled,].sort(),).toEqual(["a", "b",],);
    expect(entry.children.size,).toBe(0,);
  });

  test("isolates sync throws and async rejections while cancelling the remaining children", async () => {
    const entry = createInFlightEntry();
    const done: string[] = [];
    const errors: Array<{ id: string; message: string }> = [];
    const syncError = new Error("sync boom",);
    const asyncError = new Error("async boom",);
    registerChild(
      entry,
      child("sync", () => {
        throw syncError;
      },),
    );

    registerChild(entry, child("async", () => Promise.reject(asyncError,),),);
    registerChild(
      entry,
      child("ok", () => {
        done.push("ok",);
      },),
    );

    await interruptEntry(entry, "stop", (failed, error,) => {
      errors.push({ id: failed.id, message: error instanceof Error ? error.message : String(error,), },);
    },);

    expect(done,).toEqual(["ok",],);
    expect(errors.length,).toBe(2,);
    const byId = new Map(errors.map((entry,) => [entry.id, entry.message,]),);
    expect(byId.get("sync",),).toBe("sync boom",);
    expect(byId.get("async",),).toBe("async boom",);
    expect(entry.children.size,).toBe(0,);
  });

  test("awaits async child cancellation before resolving", async () => {
    const entry = createInFlightEntry();
    const { promise: gate, resolve: finish, } = Promise.withResolvers<void>();
    let finished = false;
    registerChild(
      entry,
      child("async", async () => {
        await gate;
        finished = true;
      },),
    );

    const pending = interruptEntry(entry, "stop",);
    await Promise.resolve();
    expect(finished,).toBe(false,);
    finish();
    await pending;
    expect(finished,).toBe(true,);
  });

  test("resolves even when a child rejects and no onError is supplied", async () => {
    const entry = createInFlightEntry();
    registerChild(entry, child("bad", () => Promise.reject(new Error("boom",),),),);
    await expect(interruptEntry(entry, "stop",),).resolves.toBeUndefined();
  });
});
