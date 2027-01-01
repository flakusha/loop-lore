// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { CancelReason, CancelSource, GenerationStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { cancelGeneration, } from "../cancellation-actions/cancel";
import { GenerationCancelledError, } from "../cancellation-actions/error";
import { clearPartialContent, getPartialContent, } from "../continuation";
import type { GenerationEvents, GenerationOptions, GenerationResult, } from "../types";
import {
  type ActiveGeneration,
  activeGenerations,
  chatToAttempt,
  completeGeneration,
  failGeneration,
  getActiveAttemptId,
  isChatGenerating,
  startGenerationTracking,
} from "./index";

// Initialize logger (same convention as cancellation-tracker.test.ts)
createLogger({ level: "error", },);

/**
 * FINDINGS (red tests below assert the desired contract; they FAIL today):
 *
 * F1 — failGeneration has no unknown-attempt guard, unlike completeGeneration
 *   (lifecycle.ts:158-159 early-return vs :240-268 always writes). A fail for
 *   an unknown/already-terminal attempt still issues a Failed DB update:
 *   fail-after-complete flips a Completed row to Failed, double-fail writes
 *   twice, and fail-after-cancel (entry removed by cancelGeneration) flips
 *   Cancelled -> Failed. Same root cause for all three F1 reds.
 * F2 — completeGeneration/failGeneration unconditionally
 *   `chatToAttempt.delete(active.chatId)` after an awaited DB write
 *   (lifecycle.ts:225-226, :280-281). If a newer generation for the same
 *   chat registers while the DB write is in flight, the stale completion
 *   deletes the NEW generation's chat mapping (getActiveAttemptId breaks
 *   while the new attempt is still running).
 */

// ── Recording fake DB (extends the mock-chain convention in
//    cancellation-tracker.test.ts: captures update `set` payloads) ──

interface FakeDb {
  db: Kysely<DB>;
  updates: Record<string, unknown>[];
  failUpdates: boolean;
  updateGate: Promise<void> | null;
}

function makeFakeDb(): FakeDb {
  const fake: FakeDb = {
    db: undefined as unknown as Kysely<DB>,
    updates: [],
    failUpdates: false,
    updateGate: null,
  };

  let gateConsumed = false;

  function chain(kind: "insert" | "update",) {
    const c = {
      set: (value: Record<string, unknown>,) => {
        fake.updates.push(value,);
        return c;
      },
      where: () => c,
      values: () => c,
      execute: async () => {
        if (kind === "update" && fake.updateGate && !gateConsumed) {
          gateConsumed = true;
          await fake.updateGate;
        }

        if (kind === "update" && fake.failUpdates) {
          throw new Error("db down",);
        }
      },
    };

    return c;
  }

  fake.db = {
    insertInto: () => chain("insert",),
    updateTable: () => chain("update",),
  } as unknown as Kysely<DB>;

  return fake;
}

interface EventCalls {
  complete: [string, GenerationResult,][];
  error: [string, Error,][];
  cancel: [string, CancelReason, string,][];
}

function makeEvents(calls: EventCalls,): GenerationEvents {
  return {
    onComplete: (attemptId, result,) => {
      calls.complete.push([attemptId, result,],);
    },
    onError: (attemptId, error,) => {
      calls.error.push([attemptId, error,],);
    },
    onCancel: (attemptId, reason, detail,) => {
      calls.cancel.push([attemptId, reason, detail,],);
    },
  };
}

function emptyCalls(): EventCalls {
  return { complete: [], error: [], cancel: [], };
}

/** Unique chat per start so parallel suites never collide on the global maps. */
async function startTracked(
  fake: FakeDb,
  opts?: { chatId?: string; events?: GenerationEvents },
): Promise<{ attemptId: string; abortSignal: AbortSignal; chatId: string }> {
  const chatId = opts?.chatId ?? `chat-${randomUUID()}`;
  const started = await startGenerationTracking({
    options: {
      chatId,
      actorId: "actor-1",
      idempotencyKey: `key-${randomUUID()}`,
      modelId: "m",
      provider: "p",
    } as GenerationOptions,
    db: fake.db,
    events: opts?.events,
  },);

  // Isolate assertions to the lifecycle call under test (start writes too).
  fake.updates.length = 0;
  return { ...started, chatId, };
}

function makeResult(overrides?: Partial<GenerationResult>,): GenerationResult {
  return {
    content: "done",
    tokenUsage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, },
    generationTimeMs: 5,
    cancelled: false,
    ...overrides,
  };
}

function stubBuffer(attemptId: string, text: string,): void {
  const active = activeGenerations.get(attemptId,)!;
  active.repetitionDetector = {
    getBufferText: () => text,
  } as unknown as ActiveGeneration["repetitionDetector"];
}

beforeEach(() => {
  activeGenerations.clear();
  chatToAttempt.clear();
  clearPartialContent();
},);

afterEach(() => {
  activeGenerations.clear();
  chatToAttempt.clear();
  clearPartialContent();
},);

describe("completeGeneration", () => {
  it("persists Completed + stats, fires onComplete once, cleans in-memory maps", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, chatId, } = await startTracked(fake, { events: makeEvents(calls,), },);
    const active = activeGenerations.get(attemptId,)!;
    active.chunksReceived = 3;
    active.charsReceived = 42;
    active.lastRenderedChunkIndex = 7;
    active.startedAt = Date.now() - 1500;

    const result = makeResult({ repetitionScore: 0.5, },);
    await completeGeneration({ attemptId, result, db: fake.db, },);

    expect(fake.updates.length,).toBe(1,);
    const set = fake.updates[0]!;
    expect(set.status,).toBe(GenerationStatus.Completed,);
    expect(set.prompt_tokens,).toBe(10,);
    expect(set.completion_tokens,).toBe(20,);
    expect(set.total_tokens,).toBe(30,);
    expect(set.streaming_chunks_received,).toBe(3,);
    expect(set.streaming_chars_received,).toBe(42,);
    expect(set.last_rendered_chunk_index,).toBe(7,);
    expect(set.repetition_score,).toBe(0.5,);
    expect(typeof set.generation_time_ms,).toBe("number",);
    expect(set.generation_time_ms as number,).toBeGreaterThanOrEqual(1500,);
    expect(typeof set.completed_at,).toBe("string",);
    // Not delivery-confirmed: persistence drops the null extra.
    expect("delivery_confirmed_at" in set,).toBe(false,);

    expect(calls.complete.length,).toBe(1,);
    expect(calls.complete[0]![0],).toBe(attemptId,);
    expect(calls.complete[0]![1],).toBe(result,);

    expect(activeGenerations.has(attemptId,),).toBe(false,);
    expect(chatToAttempt.has(chatId,),).toBe(false,);
    expect(isChatGenerating(chatId,),).toBe(false,);
    expect(getActiveAttemptId(chatId,),).toBeUndefined();
  });

  it("stamps delivery_confirmed_at when delivery was confirmed", async () => {
    const fake = makeFakeDb();
    const { attemptId, } = await startTracked(fake,);
    activeGenerations.get(attemptId,)!.deliveryConfirmed = true;

    await completeGeneration({ attemptId, result: makeResult(), db: fake.db, },);

    expect(typeof fake.updates[0]!.delivery_confirmed_at,).toBe("string",);
  });

  it("cancelled result persists Cancelled + cancel fields and stores partial content", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, } = await startTracked(fake, { events: makeEvents(calls,), },);
    stubBuffer(attemptId, "partial text",);

    await completeGeneration({
      attemptId,
      result: makeResult({
        cancelled: true,
        cancelReason: CancelReason.UserCancel,
        cancelSource: CancelSource.User,
      },),
      db: fake.db,
    },);

    expect(fake.updates.length,).toBe(1,);
    const set = fake.updates[0]!;
    expect(set.status,).toBe(GenerationStatus.Cancelled,);
    expect(set.cancel_reason,).toBe(CancelReason.UserCancel,);
    expect(set.cancel_source,).toBe(CancelSource.User,);
    expect(calls.complete.length,).toBe(1,);

    const partial = await getPartialContent(attemptId, fake.db,);
    expect(partial.content,).toBe("partial text",);
  });

  it("unknown attempt is a no-op: no DB write, no throw", async () => {
    const fake = makeFakeDb();
    await expect(
      completeGeneration({ attemptId: `missing-${randomUUID()}`, result: makeResult(), db: fake.db, },),
    ).resolves.toBeUndefined();

    expect(fake.updates.length,).toBe(0,);
  });

  it("double-complete is idempotent: second call writes nothing and fires nothing", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, } = await startTracked(fake, { events: makeEvents(calls,), },);

    await completeGeneration({ attemptId, result: makeResult(), db: fake.db, },);
    await completeGeneration({ attemptId, result: makeResult(), db: fake.db, },);

    expect(fake.updates.length,).toBe(1,);
    expect(calls.complete.length,).toBe(1,);
  });

  it("complete-after-fail does not resurrect: no extra DB write, no onComplete", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, } = await startTracked(fake, { events: makeEvents(calls,), },);

    await failGeneration({ attemptId, error: new Error("boom",), db: fake.db, },);
    fake.updates.length = 0;
    await completeGeneration({ attemptId, result: makeResult(), db: fake.db, },);

    expect(fake.updates.length,).toBe(0,);
    expect(calls.complete.length,).toBe(0,);
  });
});

describe("failGeneration", () => {
  it("persists Failed + error_message, stores partial, fires onError once, cleans maps", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, chatId, } = await startTracked(fake, { events: makeEvents(calls,), },);
    stubBuffer(attemptId, "half a reply",);
    activeGenerations.get(attemptId,)!.lastRenderedChunkIndex = 3;

    const error = new Error("boom",);
    await failGeneration({ attemptId, error, db: fake.db, },);

    expect(fake.updates.length,).toBe(1,);
    const set = fake.updates[0]!;
    expect(set.status,).toBe(GenerationStatus.Failed,);
    expect(set.error_message,).toBe("boom",);
    expect(set.last_rendered_chunk_index,).toBe(3,);
    expect(typeof set.completed_at,).toBe("string",);

    expect(calls.error.length,).toBe(1,);
    expect(calls.error[0]![0],).toBe(attemptId,);
    expect(calls.error[0]![1],).toBe(error,);

    const partial = await getPartialContent(attemptId, fake.db,);
    expect(partial.content,).toBe("half a reply",);

    expect(activeGenerations.has(attemptId,),).toBe(false,);
    expect(chatToAttempt.has(chatId,),).toBe(false,);
    expect(isChatGenerating(chatId,),).toBe(false,);
  });

  it("FINDING F1 [RED]: unknown attempt is a no-op (no DB write)", async () => {
    const fake = makeFakeDb();
    await failGeneration({ attemptId: `missing-${randomUUID()}`, error: new Error("boom",), db: fake.db, },);
    // Desired contract (mirrors completeGeneration): unknown => no write.
    // Actual: lifecycle.ts:240-268 writes a Failed update for any id.
    expect(fake.updates.length,).toBe(0,);
  });

  it("FINDING F1 [RED]: fail-after-complete does not overwrite the Completed row", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, } = await startTracked(fake, { events: makeEvents(calls,), },);

    await completeGeneration({ attemptId, result: makeResult(), db: fake.db, },);
    await failGeneration({ attemptId, error: new Error("late boom",), db: fake.db, },);

    // Desired: only the Completed write. Actual: a second Failed write
    // flips the persisted row Completed -> Failed (no-resurrect violated).
    expect(fake.updates.length,).toBe(1,);
    expect(fake.updates[0]!.status,).toBe(GenerationStatus.Completed,);
    expect(calls.error.length,).toBe(0,);
  });

  it("FINDING F1 [RED]: double-fail is idempotent (second call writes nothing)", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, } = await startTracked(fake, { events: makeEvents(calls,), },);

    await failGeneration({ attemptId, error: new Error("boom",), db: fake.db, },);
    await failGeneration({ attemptId, error: new Error("boom",), db: fake.db, },);

    // Desired: exactly one Failed write + one onError. Actual: writes twice
    // (onError correctly fires once — the entry is gone the second time).
    expect(fake.updates.length,).toBe(1,);
    expect(calls.error.length,).toBe(1,);
  });
});

describe("DB failure during terminal transition", () => {
  it("completeGeneration still cleans maps and fires onComplete when the DB update fails", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, chatId, } = await startTracked(fake, { events: makeEvents(calls,), },);
    fake.failUpdates = true;

    await expect(
      completeGeneration({ attemptId, result: makeResult(), db: fake.db, },),
    ).resolves.toBeUndefined();

    expect(calls.complete.length,).toBe(1,);
    expect(activeGenerations.has(attemptId,),).toBe(false,);
    expect(isChatGenerating(chatId,),).toBe(false,);
    expect(getActiveAttemptId(chatId,),).toBeUndefined();
  });

  it("failGeneration still cleans maps and fires onError when the DB update fails", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, chatId, } = await startTracked(fake, { events: makeEvents(calls,), },);
    fake.failUpdates = true;

    await expect(
      failGeneration({ attemptId, error: new Error("boom",), db: fake.db, },),
    ).resolves.toBeUndefined();

    expect(calls.error.length,).toBe(1,);
    expect(activeGenerations.has(attemptId,),).toBe(false,);
    expect(isChatGenerating(chatId,),).toBe(false,);
    expect(getActiveAttemptId(chatId,),).toBeUndefined();
  });
});

describe("cancel during pending work", () => {
  it("aborts the signal, fans out to side-effect jobs, fires onCancel, cleans maps; second cancel is a no-op", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, abortSignal, chatId, } = await startTracked(fake, { events: makeEvents(calls,), },);
    const active = activeGenerations.get(attemptId,)!;

    let jobCancels = 0;
    active.sideEffectJobs!.set("job-1", {
      id: "job-1",
      kind: "tts",
      cancel: () => {
        jobCancels++;
      },
    },);

    let abortEvents = 0;
    abortSignal.addEventListener("abort", () => {
      abortEvents++;
    },);

    const cancelled = cancelGeneration({
      attemptId,
      reason: CancelReason.UserCancel,
      source: CancelSource.User,
      detail: "stop",
    },);

    expect(cancelled,).toBe(true,);
    expect(abortSignal.aborted,).toBe(true,);
    expect(abortEvents,).toBe(1,);
    expect(abortSignal.reason,).toBeInstanceOf(GenerationCancelledError,);
    expect((abortSignal.reason as GenerationCancelledError).reason,).toBe(CancelReason.UserCancel,);
    expect(jobCancels,).toBe(1,);
    expect(active.status,).toBe(GenerationStatus.Cancelled,);
    expect(calls.cancel,).toEqual([[attemptId, CancelReason.UserCancel, "stop",],],);
    expect(activeGenerations.has(attemptId,),).toBe(false,);
    expect(isChatGenerating(chatId,),).toBe(false,);

    const again = cancelGeneration({
      attemptId,
      reason: CancelReason.UserCancel,
      source: CancelSource.User,
      detail: "stop",
    },);

    expect(again,).toBe(false,);
    expect(jobCancels,).toBe(1,);
    expect(calls.cancel.length,).toBe(1,);
  });

  it("completeGeneration after cancelGeneration is a no-op (in-memory entry gone)", async () => {
    const fake = makeFakeDb();
    const calls = emptyCalls();
    const { attemptId, } = await startTracked(fake, { events: makeEvents(calls,), },);

    cancelGeneration({
      attemptId,
      reason: CancelReason.UserCancel,
      source: CancelSource.User,
      detail: "stop",
    },);

    fake.updates.length = 0;
    await completeGeneration({ attemptId, result: makeResult(), db: fake.db, },);

    expect(fake.updates.length,).toBe(0,);
    expect(calls.complete.length,).toBe(0,);
  });
});

describe("terminal-transition interleavings", () => {
  it("FINDING F2 [RED]: completing a replaced attempt does not delete the new generation's chat mapping", async () => {
    const fake = makeFakeDb();
    const chatId = `chat-${randomUUID()}`;
    const first = await startTracked(fake, { chatId, },);

    // Gate the first DB update so the new generation registers mid-flight.
    const gate = Promise.withResolvers<void>();
    fake.updateGate = gate.promise;
    const completing = completeGeneration({ attemptId: first.attemptId, result: makeResult(), db: fake.db, },);

    const second = await startTracked(fake, { chatId, },);
    expect(getActiveAttemptId(chatId,),).toBe(second.attemptId,);

    gate.resolve();
    await completing;

    // Desired: the stale completion only removes its own attempt. Actual:
    // lifecycle.ts:226 deletes chatToAttempt[chatId] unconditionally,
    // orphaning the still-running replacement generation.
    expect(activeGenerations.has(second.attemptId,),).toBe(true,);
    expect(getActiveAttemptId(chatId,),).toBe(second.attemptId,);
    expect(isChatGenerating(chatId,),).toBe(true,);

    await failGeneration({ attemptId: second.attemptId, error: new Error("cleanup",), db: fake.db, },);
  });
});
