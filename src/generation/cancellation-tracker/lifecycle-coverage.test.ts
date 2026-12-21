// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { CancelReason, CancelSource, GenerationStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { StreamingRepetitionDetector, } from "../repetition-detector";
import {
  DEFAULT_POLICY_DETECTION,
  DEFAULT_REPETITION_DETECTION,
  DEFAULT_RESPONSE_LIMIT,
  type GenerationEvents,
  type GenerationResult,
  type PolicyAnalysis,
} from "../types";
import { completeGeneration, failGeneration, } from "./lifecycle";
import { activeGenerations, chatToAttempt, } from "./state";
import type { ActiveGeneration, } from "./types";

createLogger({ level: "error", },);

function clearState(): void {
  activeGenerations.clear();
  chatToAttempt.clear();
}

beforeEach(clearState,);
afterEach(clearState,);

interface MockDb {
  db: Kysely<DB>;
  updates: Record<string, unknown>[];
  updateTableCalls: () => number;
}

function makeMockDb(options: { failUpdate?: boolean } = {},): MockDb {
  const updates: Record<string, unknown>[] = [];
  let updateTableCalls = 0;

  const chain = {
    execute: async () => {
      if (options.failUpdate) {
        throw new Error("db down",);
      }
    },
    set: (values: Record<string, unknown>,) => {
      updates.push(values,);
      return chain;
    },
    values: () => chain,
    where: () => chain,
  };

  const db = {
    insertInto: () => chain,
    updateTable: () => {
      updateTableCalls += 1;
      return chain;
    },
  } as unknown as Kysely<DB>;

  return { db, updates, updateTableCalls: () => updateTableCalls, };
}

function seedActive(overrides: Partial<ActiveGeneration> = {},): ActiveGeneration {
  const active: ActiveGeneration = {
    attemptId: "attempt-1",
    chatId: "chat-1",
    parentMessageId: "message-1",
    actorId: "actor-1",
    abortController: new AbortController(),
    startedAt: Date.now() - 1000,
    repetitionDetector: new StreamingRepetitionDetector(DEFAULT_REPETITION_DETECTION,),
    policyConfig: {
      expectedPolicy: DEFAULT_POLICY_DETECTION.expectedPolicy,
      cancel: DEFAULT_POLICY_DETECTION.autoCancel,
    },
    responseLimitConfig: {
      maxResponses: DEFAULT_RESPONSE_LIMIT.maxResponsesPerTurn,
      isGroupChat: DEFAULT_RESPONSE_LIMIT.isGroupChat,
      currentCount: 0,
    },
    streaming: true,
    chunksReceived: 7,
    charsReceived: 123,
    status: GenerationStatus.Streaming,
    stepIndex: 0,
    totalSteps: 1,
    lastRenderedChunkIndex: 4,
    deliveryConfirmed: true,
    sideEffectJobs: new Map(),
    ...overrides,
  };

  activeGenerations.set(active.attemptId, active,);
  chatToAttempt.set(active.chatId, active.attemptId,);
  return active;
}

function makeResult(overrides: Partial<GenerationResult> = {},): GenerationResult {
  return {
    content: "hello",
    tokenUsage: { promptTokens: 11, completionTokens: 22, totalTokens: 33, },
    generationTimeMs: 5,
    cancelled: false,
    ...overrides,
  };
}

describe("completeGeneration", () => {
  it("returns without touching the DB for an unknown attempt", async () => {
    const { db, updates, updateTableCalls, } = makeMockDb();

    await completeGeneration({
      attemptId: "missing",
      result: makeResult(),
      db,
    },);

    expect(updateTableCalls(),).toBe(0,);
    expect(updates,).toEqual([],);
    expect(activeGenerations.size,).toBe(0,);
    expect(chatToAttempt.size,).toBe(0,);
  });

  it("completes a known attempt and removes tracking entries", async () => {
    const { db, updates, } = makeMockDb();
    const completedCalls: { attemptId: string; result: GenerationResult }[] = [];
    const events: GenerationEvents = {
      onComplete: (attemptId, result,) => {
        completedCalls.push({ attemptId, result, },);
      },
    };

    seedActive({
      events,
      startedAt: Date.now() - 1000,
      chunksReceived: 7,
      charsReceived: 123,
      lastRenderedChunkIndex: 4,
      deliveryConfirmed: true,
    },);

    const result = makeResult();

    await completeGeneration({ attemptId: "attempt-1", result, db, },);

    expect(completedCalls.length,).toBe(1,);
    expect(completedCalls[0]!.attemptId,).toBe("attempt-1",);
    expect(completedCalls[0]!.result,).toBe(result,);
    expect(activeGenerations.has("attempt-1",),).toBe(false,);
    expect(chatToAttempt.has("chat-1",),).toBe(false,);
    expect(updates.length,).toBe(1,);

    const update = updates[0]!;
    expect(update.status,).toBe(GenerationStatus.Completed,);
    expect(update.completion_tokens,).toBe(22,);
    expect(update.prompt_tokens,).toBe(11,);
    expect(update.total_tokens,).toBe(33,);
    expect(update.generation_time_ms,).toBeGreaterThanOrEqual(1000,);
    expect(update.streaming_chunks_received,).toBe(7,);
    expect(update.streaming_chars_received,).toBe(123,);
    expect(update.last_rendered_chunk_index,).toBe(4,);
    expect(typeof update.delivery_confirmed_at,).toBe("string",);
    expect(Number.isNaN(Date.parse(update.delivery_confirmed_at as string,),),).toBe(false,);
    expect(typeof update.completed_at,).toBe("string",);
    expect(Number.isNaN(Date.parse(update.completed_at as string,),),).toBe(false,);
    expect(update.repetition_score,).toBeUndefined();
    expect(update.repetition_analysis,).toBeUndefined();
    expect(update.policy_analysis,).toBeUndefined();
    expect("cancel_reason" in update,).toBe(false,);
    expect("cancel_reason_detail" in update,).toBe(false,);
    expect("cancel_source" in update,).toBe(false,);
  });

  it("serializes analyses and records cancellation metadata when cancelled", async () => {
    const { db, updates, } = makeMockDb();
    const completedCalls: string[] = [];
    seedActive({
      events: {
        onComplete: (attemptId,) => {
          completedCalls.push(attemptId,);
        },
      },
      deliveryConfirmed: false,
    },);

    const repetitionAnalysis = {
      detected: true,
      score: 0.9,
      patterns: [{ text: "ab", count: 3, positions: [0, 2, 4,], similarity: 1, },],
      sampleText: "ababab",
    };

    const policyAnalysis: PolicyAnalysis = {
      detected: true,
      policy: "nsfw",
      confidence: 0.8,
      indicators: [{ type: "keyword", description: "match", severity: "high", },],
    };

    const result = makeResult({
      cancelled: true,
      cancelReason: CancelReason.RepetitionDetected,
      cancelSource: CancelSource.AutoRepetition,
      repetitionScore: 0.9,
      repetitionAnalysis,
      policyAnalysis,
    },);

    await completeGeneration({ attemptId: "attempt-1", result, db, },);

    expect(completedCalls,).toEqual(["attempt-1",],);
    expect(activeGenerations.has("attempt-1",),).toBe(false,);
    expect(chatToAttempt.has("chat-1",),).toBe(false,);
    expect(updates.length,).toBe(1,);

    const update = updates[0]!;
    expect(update.status,).toBe(GenerationStatus.Cancelled,);
    expect(update.repetition_score,).toBe(0.9,);
    expect(JSON.parse(update.repetition_analysis as string,),).toEqual(repetitionAnalysis,);
    expect(JSON.parse(update.policy_analysis as string,),).toEqual(policyAnalysis,);
    expect(update.cancel_reason,).toBe(CancelReason.RepetitionDetected,);
    expect(update.cancel_reason_detail,).toBe(CancelReason.RepetitionDetected,);
    expect(update.cancel_source,).toBe(CancelSource.AutoRepetition,);
    // persistence.ts drops null extra fields, leaving the column NULL.
    expect("delivery_confirmed_at" in update,).toBe(false,);
  });

  it("still cleans state and fires onComplete when the DB update rejects", async () => {
    const { db, updates, } = makeMockDb({ failUpdate: true, },);
    const completedCalls: string[] = [];
    seedActive({
      events: {
        onComplete: (attemptId,) => {
          completedCalls.push(attemptId,);
        },
      },
    },);

    await expect(
      completeGeneration({ attemptId: "attempt-1", result: makeResult(), db, },),
    ).resolves.toBeUndefined();

    expect(updates.length,).toBe(1,);
    expect(completedCalls,).toEqual(["attempt-1",],);
    expect(activeGenerations.has("attempt-1",),).toBe(false,);
    expect(chatToAttempt.has("chat-1",),).toBe(false,);
  });
});

describe("failGeneration", () => {
  it("fails a known attempt with error details and removes tracking entries", async () => {
    const { db, updates, } = makeMockDb();
    const errorCalls: { attemptId: string; error: Error }[] = [];
    seedActive({
      events: {
        onError: (attemptId, error,) => {
          errorCalls.push({ attemptId, error, },);
        },
      },
      lastRenderedChunkIndex: 4,
    },);

    const error = new Error("boom",);

    await failGeneration({ attemptId: "attempt-1", error, db, },);

    expect(errorCalls.length,).toBe(1,);
    expect(errorCalls[0]!.attemptId,).toBe("attempt-1",);
    expect(errorCalls[0]!.error,).toBe(error,);
    expect(activeGenerations.has("attempt-1",),).toBe(false,);
    expect(chatToAttempt.has("chat-1",),).toBe(false,);
    expect(updates.length,).toBe(1,);

    const update = updates[0]!;
    expect(update.status,).toBe(GenerationStatus.Failed,);
    expect(update.error_message,).toBe("boom",);
    expect(typeof update.completed_at,).toBe("string",);
    expect(Number.isNaN(Date.parse(update.completed_at as string,),),).toBe(false,);
    expect(update.last_rendered_chunk_index,).toBe(4,);
  });

  it("handles an unknown attempt without touching existing tracking entries", async () => {
    const { db, updates, } = makeMockDb();
    seedActive({ attemptId: "other-attempt", chatId: "other-chat", },);

    await failGeneration({ attemptId: "missing", error: new Error("nope",), db, },);

    expect(activeGenerations.has("other-attempt",),).toBe(true,);
    expect(chatToAttempt.get("other-chat",),).toBe("other-attempt",);
    expect(activeGenerations.has("missing",),).toBe(false,);
    expect(updates.length,).toBe(1,);

    const update = updates[0]!;
    expect(update.status,).toBe(GenerationStatus.Failed,);
    expect(update.error_message,).toBe("nope",);
    expect(typeof update.completed_at,).toBe("string",);
    expect("last_rendered_chunk_index" in update,).toBe(false,);
  });

  it("still cleans state and fires onError when the DB update rejects", async () => {
    const { db, updates, } = makeMockDb({ failUpdate: true, },);
    const errorCalls: string[] = [];
    seedActive({
      events: {
        onError: (attemptId,) => {
          errorCalls.push(attemptId,);
        },
      },
    },);

    await expect(
      failGeneration({ attemptId: "attempt-1", error: new Error("boom",), db, },),
    ).resolves.toBeUndefined();

    expect(updates.length,).toBe(1,);
    expect(errorCalls,).toEqual(["attempt-1",],);
    expect(activeGenerations.has("attempt-1",),).toBe(false,);
    expect(chatToAttempt.has("chat-1",),).toBe(false,);
  });
});
