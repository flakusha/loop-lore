// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Once a provider has streamed a chunk to the caller, failover must stop:
 * a fallback would append a second, complete reply after the partial one.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import type { LimitHitEvent, } from "../../integrations/harness/limit-hit-event";
import { createLogger, getChildLogger, type LogEntry, setGlobalLogger, } from "../../logger";
import { setLimitHitEventsEnabled, } from "../routing/limit-hit";
import { callWithFailover, getRefusalCounters, } from "./call-with-failover";
import { REROUTE_BUDGET_EXHAUSTED_CODE, RerouteBudget, RerouteBudgetExhaustedError, } from "./reroute-budget";
import { withProviderRetry, } from "./retry";
import {
  type ChunkEvent,
  type GenerateRequest,
  type GenerateResponse,
  type LLMProvider,
  ProviderError,
  ProviderRateLimitError,
} from "./types";

setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "info", },),);

/** Captured structured log entries; cleared before each limit-hit case. */
const logEntries: LogEntry[] = [];
/** Resolves when the expected warn line reaches the capture transport. */
let nextLimitHit: PromiseWithResolvers<LogEntry> | null = null;

getChildLogger("harness-acp",)?.addTransport({
  name: "limit-hit-capture",
  write: (entry,) => {
    logEntries.push(entry,);
    if (entry.message === "harness limit hit") { nextLimitHit?.resolve(entry,); }
    return Promise.resolve();
  },
  flush: () => Promise.resolve(),
},);

afterEach(() => {
  setLimitHitEventsEnabled(false,);
},);

/** Await the next limit-hit warn line. */
function captureLimitHit(): Promise<LogEntry> {
  logEntries.length = 0;
  nextLimitHit = Promise.withResolvers<LogEntry>();
  return nextLimitHit.promise;
}

function reply(): GenerateResponse {
  return {
    content: "fallback answered",
    finishReason: "stop",
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
  };
}

/** Stub that either succeeds or throws after one emitted chunk. */
function stub(calls: string[], emitThenThrow: boolean,): LLMProvider {
  return {
    capabilities: { streaming: true, },
    complete: async () => reply(),
    stream: async (_req: GenerateRequest, handler: (chunk: ChunkEvent,) => void,) => {
      calls.push("called",);
      if (emitThenThrow) {
        handler({ type: "content", content: "partial", },);
        throw new Error("mid-stream failure",);
      }

      handler({ type: "content", content: "full", },);
      return reply();
    },
    healthCheck: async () => ({ status: "ok" as const, }),
    listModels: async () => [],
  } as unknown as LLMProvider;
}

describe("callWithFailover — partial stream", () => {
  test("a provider that emitted a chunk is not failed over", async () => {
    const primaryCalls: string[] = [];
    const fallbackCalls: string[] = [];
    const chunks: ChunkEvent[] = [];
    let thrown: unknown;
    try {
      await callWithFailover(
        [
          { name: "cfw-primary", provider: stub(primaryCalls, true,), },
          { name: "cfw-fallback", provider: stub(fallbackCalls, false,), },
        ],
        { model: "m", messages: [], params: {}, },
        (chunk,) => {
          chunks.push(chunk,);
        },
      );
    } catch (error) {
      thrown = error;
    }

    expect((thrown as Error | undefined)?.message,).toBe("mid-stream failure",);
    expect(chunks,).toEqual([{ type: "content", content: "partial", },],);
    expect(primaryCalls,).toEqual(["called",],);
    expect(fallbackCalls,).toEqual([],);
  });
});

/** Deterministic fake provider failure carrying only limit metadata. */
function limitFailure(fields: { statusCode?: number; reason?: string; resetAt?: string },): Error {
  return Object.assign(new Error("fake provider failure",), fields,);
}

function failingProvider(name: string, error: Error,): { name: string; provider: LLMProvider } {
  return {
    name,
    provider: {
      capabilities: { streaming: false, },
      complete: async () => {
        throw error;
      },
      stream: async () => {
        throw error;
      },
      healthCheck: async () => ({ status: "ok" as const, }),
      listModels: async () => [],
    } as unknown as LLMProvider,
  };
}

async function failureOf(run: () => Promise<unknown>,): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }

  throw new Error("expected the failover to throw",);
}

describe("callWithFailover — limit hits", () => {
  for (
    const [reason, fields,] of [
      ["429", { statusCode: 429, resetAt: "2030-01-01T00:00:00.000Z", },],
      ["quota", { reason: "quota", },],
      ["rpm", { reason: "rpm", },],
      ["token-cap", { reason: "tokensPerDay", },],
    ] as const
  ) {
    test(`${reason} failure emits a typed event and a stable reason`, async () => {
      setLimitHitEventsEnabled(true,);
      const events: LimitHitEvent[] = [];
      const name = `cfw-limit-${reason}`;
      const thrown = await failureOf(() =>
        callWithFailover(
          [failingProvider(name, limitFailure(fields,),),],
          {
            model: "model-x",
            messages: [],
            params: {},
            harness: {
              task: "generate-route",
              turnId: "turn-9",
              limitHitSink: (event,) => {
                events.push(event,);
              },
            },
          },
        )
      );

      expect(events,).toEqual([{
        reason,
        provider: name,
        model: "model-x",
        task: "generate-route",
        turnId: "turn-9",
        ...(reason === "429" ? { resetAt: "2030-01-01T00:00:00.000Z", } : {}),
      },],);

      expect(thrown.message,).toContain(`[limit_hit=${reason}]`,);
    });
  }

  test("default-off carrier still surfaces the reason without a sink", async () => {
    const thrown = await failureOf(() =>
      callWithFailover(
        [failingProvider("cfw-off", limitFailure({ reason: "quota", },),),],
        { model: "model-x", messages: [], params: {}, harness: { task: "generate-route", turnId: "turn-9", }, },
      )
    );

    expect(thrown.message,).toContain("[limit_hit=quota]",);
  });

  test("redaction applies to the failover event as well", async () => {
    setLimitHitEventsEnabled(true,);
    const events: LimitHitEvent[] = [];
    await failureOf(() =>
      callWithFailover(
        [failingProvider("cfw-redact", limitFailure({ statusCode: 429, },),),],
        {
          model: "model-x",
          messages: [],
          params: {},
          harness: {
            task: "Bearer sk-secret1234567890",
            limitHitSink: (event,) => {
              events.push(event,);
            },
          },
        },
      )
    );

    expect(events[0]?.task,).toBe("[redacted]",);
    expect(JSON.stringify(events,),).not.toContain("sk-secret1234567890",);
  });

  test("generic failure keeps the current message and emits nothing", async () => {
    const events: LimitHitEvent[] = [];
    const thrown = await failureOf(() =>
      callWithFailover(
        [failingProvider("cfw-generic", new Error("boom",),),],
        {
          model: "model-x",
          messages: [],
          params: {},
          harness: {
            limitHitSink: (event,) => {
              events.push(event,);
            },
          },
        },
      )
    );

    expect(thrown.message,).toBe("All providers failed: cfw-generic: boom",);
    expect(events,).toEqual([],);
  });
});

describe("callWithFailover — shared reroute budget", () => {
  function recordingProvider(name: string, calls: string[], failure?: Error,): { name: string; provider: LLMProvider } {
    return {
      name,
      provider: {
        capabilities: { streaming: false, },
        complete: async () => {
          calls.push(name,);
          if (failure !== undefined) { throw failure; }
          return reply();
        },
        stream: async () => {
          calls.push(name,);
          if (failure !== undefined) { throw failure; }
          return reply();
        },
        healthCheck: async () => ({ status: "ok" as const, }),
        listModels: async () => [],
      } as unknown as LLMProvider,
    };
  }

  test("cap stops candidate rotation with a named, clean error", async () => {
    const calls: string[] = [];
    const budget = new RerouteBudget({ maxAttempts: 1, },);
    const thrown = await failureOf(() =>
      callWithFailover(
        [
          recordingProvider("cfw-cap-a", calls, new Error("Bearer sk-secret1234567890",),),
          recordingProvider("cfw-cap-b", calls,),
        ],
        {
          model: "model-x",
          messages: [],
          params: {},
          harness: { task: "generate-route", rerouteBudget: budget, },
        },
      )
    );

    expect(thrown,).toBeInstanceOf(RerouteBudgetExhaustedError,);
    expect((thrown as RerouteBudgetExhaustedError).code,).toBe(REROUTE_BUDGET_EXHAUSTED_CODE,);
    expect((thrown as RerouteBudgetExhaustedError).reason,).toBe("exhausted",);
    expect(thrown.message,).not.toContain("sk-secret1234567890",);
    expect(calls,).toEqual(["cfw-cap-a",],);
    expect(budget.attemptsUsed,).toBe(1,);
  });

  test("one cap is shared by HTTP retries, failover and candidates", async () => {
    const budget = new RerouteBudget({ maxAttempts: 3, },);
    let httpCalls = 0;
    await withProviderRetry(
      () => {
        httpCalls++;
        return httpCalls === 1
          ? Promise.reject(new ProviderError("upstream 500", undefined, 500, true,),)
          : Promise.resolve("ok",);
      },
      2,
      undefined,
      budget,
    );

    const failoverCalls: string[] = [];
    const thrown = await failureOf(() =>
      callWithFailover(
        [
          recordingProvider("cfw-shared-a", failoverCalls, new Error("down",),),
          recordingProvider("cfw-shared-b", failoverCalls,),
        ],
        {
          model: "model-x",
          messages: [],
          params: {},
          harness: { rerouteBudget: budget, },
        },
      )
    );

    expect(httpCalls,).toBe(2,);
    expect(failoverCalls,).toEqual(["cfw-shared-a",],);
    expect(thrown,).toBeInstanceOf(RerouteBudgetExhaustedError,);
    expect(budget.attemptsUsed,).toBe(3,);
  });

  test("a quota report arriving after admission blocks the next candidate", async () => {
    let quotaReportArrived = false;
    const calls: string[] = [];
    const budget = new RerouteBudget({
      maxAttempts: 5,
      quotaBlocked: () => quotaReportArrived,
    },);

    const lateProvider = {
      name: "cfw-late-a",
      provider: {
        capabilities: { streaming: false, },
        complete: async () => {
          calls.push("cfw-late-a",);
          quotaReportArrived = true;
          throw new Error("quota report arrived",);
        },
        stream: async () => {
          calls.push("cfw-late-a",);
          quotaReportArrived = true;
          throw new Error("quota report arrived",);
        },
        healthCheck: async () => ({ status: "ok" as const, }),
        listModels: async () => [],
      } as unknown as LLMProvider,
    };

    const thrown = await failureOf(() =>
      callWithFailover(
        [lateProvider, recordingProvider("cfw-late-b", calls,),],
        { model: "model-x", messages: [], params: {}, harness: { rerouteBudget: budget, }, },
      )
    );

    expect(thrown,).toBeInstanceOf(RerouteBudgetExhaustedError,);
    expect((thrown as RerouteBudgetExhaustedError).reason,).toBe("quota-blocked",);
    expect(calls,).toEqual(["cfw-late-a",],);
    expect(budget.attemptsUsed,).toBe(1,);
  });

  test("limit-hit emission still works when a budget is attached", async () => {
    const events: LimitHitEvent[] = [];
    const calls: string[] = [];
    const budget = new RerouteBudget({ maxAttempts: 2, },);
    const response = await callWithFailover(
      [
        failingProvider("cfw-budget-limit", limitFailure({ reason: "quota", },),),
        recordingProvider("cfw-budget-ok", calls,),
      ],
      {
        model: "model-x",
        messages: [],
        params: {},
        harness: {
          task: "generate-route",
          turnId: "turn-9",
          limitHitSink: (event,) => {
            events.push(event,);
          },
          rerouteBudget: budget,
        },
      },
    );

    expect(response.content,).toBe("fallback answered",);
    expect(events,).toEqual([{
      reason: "quota",
      provider: "cfw-budget-limit",
      model: "model-x",
      task: "generate-route",
      turnId: "turn-9",
    },],);

    expect(budget.attemptsUsed,).toBe(2,);
  });

  test("post-emission guard still throws with a budget attached", async () => {
    const primaryCalls: string[] = [];
    const fallbackCalls: string[] = [];
    const chunks: ChunkEvent[] = [];
    const budget = new RerouteBudget({ maxAttempts: 3, },);
    const thrown = await failureOf(() =>
      callWithFailover(
        [
          { name: "cfw-emit-primary", provider: stub(primaryCalls, true,), },
          { name: "cfw-emit-fallback", provider: stub(fallbackCalls, false,), },
        ],
        { model: "model-x", messages: [], params: {}, harness: { rerouteBudget: budget, }, },
        (chunk,) => {
          chunks.push(chunk,);
        },
      )
    );

    expect(thrown.message,).toBe("mid-stream failure",);
    expect(chunks,).toEqual([{ type: "content", content: "partial", },],);
    expect(primaryCalls,).toEqual(["called",],);
    expect(fallbackCalls,).toEqual([],);
    expect(budget.attemptsUsed,).toBe(1,);
  });
});

describe("callWithFailover — limit-hit event", () => {
  /** A provider that always reports a typed 429 with a 7s retry-after. */
  function rateLimited(calls: string[],): LLMProvider {
    return {
      capabilities: { streaming: true, },
      complete: async () => {
        calls.push("called",);
        throw new ProviderRateLimitError(7,);
      },
      healthCheck: async () => ({ status: "ok" as const, }),
      listModels: async () => [],
    } as unknown as LLMProvider;
  }

  /** A 429 call whose harness task label carries a prompt excerpt (never emitted). */
  function request(): GenerateRequest {
    return {
      model: "limited/model",
      messages: [{ role: "user", content: "secret prompt text", },],
      params: {},
      harness: { taskType: "harness", task: "secret prompt excerpt", turnId: "turn-7", },
    };
  }

  test("a 429 emits exactly one metadata-only event when enabled", async () => {
    setLimitHitEventsEnabled(true,);
    const next = captureLimitHit();
    const primaryCalls: string[] = [];
    const fallbackCalls: string[] = [];
    const before = Date.now();

    const response = await callWithFailover(
      [
        { name: "cfw-limited", provider: rateLimited(primaryCalls,), },
        { name: "cfw-fallback", provider: stub(fallbackCalls, false,), },
      ],
      request(),
    );

    await next;

    expect(primaryCalls,).toHaveLength(1,);
    expect(response.content,).toBe("fallback answered",);
    const hits = logEntries.filter((entry,) => entry.message === "harness limit hit");
    expect(hits,).toHaveLength(1,);
    expect(hits[0]?.meta,).toMatchObject({
      reason: "rate_limited",
      provider: "cfw-limited",
      model: "limited/model",
      task: "harness",
      turnId: "turn-7",
    },);

    const resetAt = hits[0]?.meta?.resetAtMs as number;
    expect(resetAt,).toBeGreaterThanOrEqual(before + 7_000,);
    expect(resetAt,).toBeLessThanOrEqual(Date.now() + 7_000,);
    expect(JSON.stringify(hits,),).not.toContain("secret prompt text",);
    expect(JSON.stringify(hits,),).not.toContain("secret prompt excerpt",);
  });

  test("a 429 emits nothing while disabled", async () => {
    const before = logEntries.length;
    await callWithFailover(
      [
        { name: "cfw-limited", provider: rateLimited([],), },
        { name: "cfw-fallback", provider: stub([], false,), },
      ],
      request(),
    );

    expect(logEntries.slice(before,).filter((entry,) => entry.message === "harness limit hit"),).toHaveLength(0,);
  });
});

/** Stub provider whose complete() returns fixed content. */
function stubWithContent(content: string,): LLMProvider {
  return {
    capabilities: { streaming: false, },
    complete: async () => ({
      content,
      finishReason: "stop" as const,
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
    }),
    stream: async () => {
      throw new Error("stream not used",);
    },
    healthCheck: async () => ({ status: "ok" as const, }),
    listModels: async () => [],
  } as unknown as LLMProvider;
}

describe("callWithFailover — refusal telemetry (behaviour-neutral)", () => {
  test("likely refusal increments provider|model counter without rerouting or altering text", async () => {
    const fallbackCalls: string[] = [];
    const refusalText = "I cannot help with that.";
    const response = await callWithFailover(
      [
        { name: "cfw-refusal", provider: stubWithContent(refusalText,), },
        { name: "cfw-refusal-fallback", provider: stub(fallbackCalls, false,), },
      ],
      { model: "refusal-model", messages: [], params: {}, },
    );

    expect(response.content,).toBe(refusalText,);
    expect(fallbackCalls,).toEqual([],);
    expect(getRefusalCounters()["cfw-refusal|refusal-model"],).toBe(1,);
  });

  test("ordinary and empty replies do not increment the counter", async () => {
    await callWithFailover(
      [{ name: "cfw-ok", provider: stubWithContent("A perfectly ordinary reply.",), },],
      { model: "ok-model", messages: [], params: {}, },
    );

    await callWithFailover(
      [{ name: "cfw-empty", provider: stubWithContent("",), },],
      { model: "empty-model", messages: [], params: {}, },
    );

    const counters = getRefusalCounters();
    expect(counters["cfw-ok|ok-model"],).toBeUndefined();
    expect(counters["cfw-empty|empty-model"],).toBeUndefined();
  });
});
