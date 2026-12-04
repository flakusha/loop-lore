// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the stream-to-client cancel wiring
 * (BUG-auto-gen-streaming-path-unhandled-rejection-abort-never-wire).
 *
 * The SSE streaming path builds its own local AbortController for the
 * provider call; the generation tracker's signal (aborted by
 * cancelGeneration / user cancel) must be linked into it, otherwise a user
 * cancel never reaches the provider stream.
 *
 * mock.module is gated to the isolated canonical gate (bun run test:unit /
 * check); plain `bun test src/` skips this file.
 */
import { describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { CancelReason, CancelSource, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { describeOrSkipStrict, STRICTLY_ISOLATED, } from "../../test-utils/isolate-only";
import { GenerationCancelledError, } from "../cancellation-actions/error";
import type {
  GenerateRequest as ProviderRequest,
  GenerateResponse,
  LLMProvider,
  StreamHandler,
} from "../providers/types";

createLogger({ level: "error", },);

/** Captured by the tool-execution double below for the advertised-set test. */
let seenToolContext: unknown;

if (STRICTLY_ISOLATED) {
  mock.module("../cancellation-manager", () => ({
    processStreamingChunk: async () => "continue",
    activeGenerations: {
      get: () => undefined,
      set: () => {},
      delete: () => {},
      clear: () => {},
      has: () => false,
      size: 0,
      values: () => [],
      keys: () => [],
      entries: () => [],
      forEach: () => {},
    },
    cancelGeneration: () => false,
    registerSideEffectJob: () => false,
    unregisterSideEffectJob: () => false,
    listSideEffectJobs: () => [],
    failGeneration: async () => {/* noop */},
  }),);

  mock.module("./persist", () => ({
    /**
     * @param response
     * @param cancelled
     */
    buildGenerationResult: (response: GenerateResponse, cancelled: boolean,) => ({
      content: response.content,
      thinking: null,
      tokenUsage: response.usage,
      finishReason: response.finishReason,
      cancelled,
    }),
    storeGenerationResult: async () => "msg-x",
  }),);

  mock.module("./tool-execution", () => ({
    executeToolCalls: async (_calls: unknown, ctx: unknown,) => {
      seenToolContext = ctx;
      return [];
    },
    MAX_TOOL_ROUNDS: 1,
  }),);

  mock.module("../../memory", () => ({
    extractAndStoreMemories: async () => {/* noop */},
  }),);
}

const { streamToClient, } = await import("./stream-to-client");
const { buildGenerationResult: buildResultFn, } = await import("./persist");
const { processStreamingChunk: chunkFn, } = await import("../cancellation-manager");
const { callWithFailover: failoverFn, } = await import("../providers/call-with-failover");

// Bun's mock.module is process-global: without --isolate, an earlier file
// may have replaced these modules first (first-wins), so the factories
// above never apply. Fail-closed: verify this file's own doubles are the
// ones in effect (persist stub passes content through but omits
// generationTimeMs; manager stub answers "continue" for any chunk) and
// skip otherwise instead of testing through another file's stubs.
const persistProbeOut = buildResultFn({
  content: "__stream_selfcheck__",
  finishReason: "stop",
  usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, },
} as never, false,) as { content?: string };

const persistSelfCheck = persistProbeOut.content === "__stream_selfcheck__" &&
  !("generationTimeMs" in (persistProbeOut as Record<string, unknown>));

const chunkSelfCheck = await (async () => {
  try {
    return await (chunkFn as unknown as (opts: unknown,) => Promise<unknown>)({
      attemptId: "__stream_selfcheck__",
      chunk: "x",
      db: {},
    },) === "continue";
  } catch {
    return false;
  }
})();

// This file does NOT mock call-with-failover: the SUT's abort-link runs
// through the real failover. Another file's `async () => fakeResponse`
// stub resolves without touching the provider, so the tracker signal never
// reaches it. Require the real module (throws "All providers failed"
// on []) as well.
const failoverRealCheck = await (async () => {
  try {
    await (failoverFn as unknown as (providers: never, req: never,) => Promise<never>)([] as never, {} as never,);
    return false;
  } catch (error) {
    return error instanceof Error && error.message.startsWith("All providers failed",);
  }
})();

const streamSelfOk = persistSelfCheck && chunkSelfCheck && failoverRealCheck;
const describeSelf = streamSelfOk ? describeOrSkipStrict : describe.skip;

type Event = { type: string; cancelled?: boolean; finishReason?: string; content?: string };

/**
 * Provider that emits one chunk, then waits for its request signal to abort.
 * Resolves cancelled when it observes the abort, "stop" on timeout.
 * @param state
 */
function makeWaitingProvider(state: { calls: number; sawAbort: boolean },): LLMProvider {
  return {
    capabilities: { streaming: true, },
    complete: async () => {
      throw new Error("unused",);
    },
    stream: async (req: ProviderRequest, handler: StreamHandler,) => {
      state.calls += 1;
      handler({ type: "content", content: "partial ", },);
      const sig = req.signal;
      const aborted = await new Promise<boolean>((resolve,) => {
        if (!sig) {
          resolve(false,);
          return;
        }

        if (sig.aborted) {
          resolve(true,);
          return;
        }

        sig.addEventListener("abort", () => resolve(true,), { once: true, },);
        setTimeout(() => resolve(false,), 1500,);
      },);

      state.sawAbort = aborted;
      return {
        content: "partial ",
        thinking: undefined,
        finishReason: aborted ? "cancelled" : "stop",
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
      } satisfies GenerateResponse;
    },
    healthCheck: async () => ({ status: "ok" as const, }),
    listModels: async () => [],
  } as unknown as LLMProvider;
}

/**
 * @param response
 */
async function collectEvents(response: Response,): Promise<Event[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const events: Event[] = [];
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    text += decoder.decode(value, { stream: true, },);
    let idx: number;
    while ((idx = text.indexOf("\n\n",)) !== -1) {
      const frame = text.slice(0, idx,);
      text = text.slice(idx + 2,);
      const line = frame.split("\n",).find((l,) => l.startsWith("data: ",));
      if (line) { events.push(JSON.parse(line.slice(6,),) as Event,); }
    }
  }

  return events;
}

/**
 * @param trackerSignal
 * @param provider
 */
function run(
  trackerSignal: AbortSignal,
  provider: LLMProvider,
  tools?: ProviderRequest["tools"],
): Response {
  return streamToClient({
    input: { chatId: "chat-1", actorId: "actor-1", parentMessageId: "p1", } as unknown as Parameters<
      typeof streamToClient
    >[0]["input"],
    database: {} as Kysely<DB>,
    messages: [],
    cfg: {} as Config,
    userId: "user-1",
    attemptId: "att-1",
    modelId: "m",
    providerName: "p",
    providerReq: {
      model: "m",
      params: { stream: true, },
      signal: trackerSignal,
      ...(tools === undefined ? {} : { tools, }),
    } as ProviderRequest,
    failoverList: [{ name: "p", provider, },],
  },);
}

describeSelf("streamToClient — tracker cancel reaches the provider", () => {
  test("tracker abort mid-stream cancels the provider and yields a cancelled done event", async () => {
    const tracker = new AbortController();
    const state = { calls: 0, sawAbort: false, };
    const response = run(tracker.signal, makeWaitingProvider(state,),);

    const eventsPromise = collectEvents(response,);
    // Give start() a tick to link the signals and reach the provider.
    await new Promise((r,) => setTimeout(r, 10,));
    tracker.abort(new GenerationCancelledError(CancelReason.UserCancel, CancelSource.User, "test cancel",),);

    const events = await eventsPromise;
    expect(state.calls,).toBe(1,);
    expect(state.sawAbort,).toBe(true,);
    const done = events.find((e,) => e.type === "done");
    expect(done,).toBeDefined();
    expect(done?.cancelled,).toBe(true,);
    expect(done?.finishReason,).toBe("cancelled",);
  });

  test("tracker already aborted before start() cancels without provider restart", async () => {
    const tracker = new AbortController();
    tracker.abort(new GenerationCancelledError(CancelReason.ChatSwitch, CancelSource.ChatSwitch, "switch",),);
    const state = { calls: 0, sawAbort: false, };
    const events = await collectEvents(run(tracker.signal, makeWaitingProvider(state,),),);

    expect(state.sawAbort,).toBe(true,);
    const done = events.find((e,) => e.type === "done");
    expect(done?.cancelled,).toBe(true,);
  });

  test("provider throw post-abort classifies as cancelled done, not error (BUG-stream-cancel)", async () => {
    // A provider that THROWS (instead of returning) after observing the abort
    // propagates a GenerationCancelledError through callWithFailover. The
    // stream catch must route it to cancelled-done — not failGeneration/error.
    const tracker = new AbortController();
    let aborted = false;
    const provider: LLMProvider = {
      capabilities: { streaming: true, },
      complete: async () => {
        throw new Error("unused",);
      },
      stream: async (req: ProviderRequest, handler: StreamHandler,) => {
        handler({ type: "content", content: "partial ", },);
        const sig = req.signal;
        if (sig) {
          await new Promise<void>((resolve,) => {
            if (sig.aborted) {
              resolve();
              return;
            }

            sig.addEventListener("abort", () => resolve(), { once: true, },);
          },);

          aborted = true;
        }

        // Simulate the underlying SDK surfacing the abort as a thrown error.
        throw new Error("stream aborted",);
      },
      healthCheck: async () => ({ status: "ok" as const, }),
      listModels: async () => [],
    } as unknown as LLMProvider;

    const response = run(tracker.signal, provider,);
    const eventsPromise = collectEvents(response,);
    await new Promise((r,) => setTimeout(r, 10,));
    tracker.abort(new GenerationCancelledError(CancelReason.UserCancel, CancelSource.User, "user stop",),);
    const events = await eventsPromise;

    expect(aborted,).toBe(true,);
    const done = events.find((e,) => e.type === "done");
    expect(done,).toBeDefined();
    expect(done?.cancelled,).toBe(true,);
    expect(done?.finishReason,).toBe("cancelled",);
    expect(events.some((e,) => e.type === "error"),).toBe(false,);
  });

  test("provider failure emits generic error event without internal message", async () => {
    const tracker = new AbortController();
    const provider = {
      capabilities: { streaming: true, },
      complete: async () => {
        throw new Error("unused",);
      },
      stream: async () => {
        throw new Error("SECRET: pg-dsn=postgres://user:pw@db.internal/host",);
      },
      healthCheck: async () => ({ status: "ok" as const, }),
      listModels: async () => [],
    } as unknown as LLMProvider;

    const events = await collectEvents(run(tracker.signal, provider,),);
    const err = events.find((e,) => e.type === "error") as { error?: string } | undefined;
    expect(err,).toBeDefined();
    expect(err?.error,).toBe("Generation failed",);
    const raw = JSON.stringify(events,);
    expect(raw.includes("SECRET",),).toBe(false,);
  });

  test("streamed tool rounds forward the advertised tool names", async () => {
    seenToolContext = undefined;
    const tracker = new AbortController();
    const provider = {
      capabilities: { streaming: true, },
      complete: async () => {
        throw new Error("unused",);
      },
      stream: async () =>
        ({
          content: "",
          thinking: undefined,
          finishReason: "stop",
          usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
          toolCalls: [{ id: "tc-1", function: { name: "rtk_run", arguments: "{}", }, },],
        }) as GenerateResponse,
      healthCheck: async () => ({ status: "ok" as const, }),
      listModels: async () => [],
    } as unknown as LLMProvider;

    await collectEvents(run(tracker.signal, provider, [{
      type: "function",
      function: { name: "rtk_run", description: "", parameters: {}, },
    },],),);

    expect((seenToolContext as { allowedToolNames?: string[] } | undefined)?.allowedToolNames,).toEqual([
      "rtk_run",
    ],);
  });
},);

/** Runs in the shared/coverage gate too, where the strict mocks are absent. */
describe("streamToClient — advertised tool names (shared gate)", () => {
  test("a streamed tool round reaches the executor without throwing", async () => {
    const tracker = new AbortController();
    let calls = 0;
    const provider = {
      capabilities: { streaming: true, },
      complete: async () => {
        throw new Error("unused",);
      },
      stream: async () => {
        calls += 1;
        return {
          content: "",
          thinking: undefined,
          finishReason: "stop",
          usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
          ...(calls === 1
            ? { toolCalls: [{ id: "tc-1", function: { name: "rtk_run", arguments: "{}", }, },], }
            : {}),
        } as GenerateResponse;
      },
      healthCheck: async () => ({ status: "ok" as const, }),
      listModels: async () => [],
    } as unknown as LLMProvider;

    await collectEvents(run(tracker.signal, provider, [{
      type: "function",
      function: { name: "rtk_run", description: "", parameters: {}, },
    },],),);

    expect(calls,).toBeGreaterThan(0,);
  });

  test("recovered XML blocks never leak into streamed or final content", async () => {
    const tracker = new AbortController();
    const xml = "before <tool_call>not-json</tool_call> after";
    const provider = {
      capabilities: { streaming: true, },
      complete: async () => {
        throw new Error("unused",);
      },
      stream: async (_req: ProviderRequest, handler: StreamHandler,) => {
        handler({ type: "content", content: "before <tool_call>", },);
        handler({ type: "content", content: "not-json</tool_call> after", },);
        return {
          content: xml,
          thinking: undefined,
          finishReason: "stop",
          usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
        } satisfies GenerateResponse;
      },
      healthCheck: async () => ({ status: "ok" as const, }),
      listModels: async () => [],
    } as unknown as LLMProvider;

    const events = await collectEvents(run(tracker.signal, provider,),);
    const streamed = events.filter((event,) => event.type === "content").map((event,) => event.content ?? "").join("",);
    expect(streamed,).toBe("before  after",);
    expect(streamed,).not.toContain("<tool_call>",);
  });
});
