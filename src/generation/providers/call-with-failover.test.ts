// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Once a provider has streamed a chunk to the caller, failover must stop:
 * a fallback would append a second, complete reply after the partial one.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { createLogger, getChildLogger, type LogEntry, setGlobalLogger, } from "../../logger";
import { setLimitHitEventsEnabled, } from "../routing/limit-hit";
import { callWithFailover, } from "./call-with-failover";
import { ProviderRateLimitError, } from "./types";
import type { ChunkEvent, GenerateRequest, GenerateResponse, LLMProvider, } from "./types";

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
