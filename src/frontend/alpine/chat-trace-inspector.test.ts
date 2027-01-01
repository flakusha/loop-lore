// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt/turn trace inspector frontend state tests: load/render view model,
 * non-OK and malformed response errors, missing ids, close reset, stale
 * response protection.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { type ChatTraceData, chatTraceInspector, } from "./chat-trace-inspector";

const globals = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
};

const originalFetch = globals.apiFetch;

let calls: { url: string; method: string }[] = [];
let nextResponse: () => Promise<Response> = () => Promise.resolve(Response.json(TRACE,),);

function stubFetch(): void {
  globals.apiFetch = (url, opts,) => {
    calls.push({ url, method: String(opts?.method ?? "GET",), },);
    return nextResponse();
  };
}

const TRACE: ChatTraceData = {
  traceId: "chat-1:msg-target",
  chatId: "chat-1",
  targetMessageId: "msg-target",
  turnParentMessageId: "msg-parent",
  messages: [
    {
      id: "msg-target",
      role: "assistant",
      contentType: "text",
      actorId: "actor-ai",
      parentId: "msg-parent",
      createdAt: "2026-12-31T10:00:04.000Z",
      modelId: "gpt-test",
      provider: "openai",
      status: "confirmed",
      generationTimeMs: 320,
      contentAvailable: true,
      contentPreview: "Assistant output.",
      contentTruncated: false,
      toolCalls: [],
      toolResult: null,
      quality: { presetName: "default", insertKind: "generated", finishReason: "stop", repetitionRate: 0.1, },
    },
  ],
  messagesTruncated: false,
  attempts: [
    {
      id: "att-1",
      parentAttemptId: null,
      modelId: "gpt-fail",
      provider: "openai",
      status: "failed",
      cancelReason: null,
      cancelSource: null,
      cancelDetail: null,
      errorMessage: "provider exploded",
      startedAt: "2026-12-31T10:00:01.000Z",
      completedAt: "2026-12-31T10:00:01.500Z",
      generationTimeMs: 100,
      continuationCount: null,
      usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10, },
    },
  ],
  attemptsTruncated: false,
  usage: {
    basis: "attempts",
    cumulative: { promptTokens: 60, completionTokens: 20, totalTokens: 80, attemptsWithUsage: 3, },
    message: { promptTokens: 999, completionTokens: 888, totalTokens: 1887, },
  },
  layerTrace: {
    sections: [
      { name: "system", chars: 10, tokens: 2, dropped: false, },
      { name: "history", chars: 20, tokens: 5, dropped: true, },
    ],
    compression: { droppedTokens: 3, droppedSections: ["lore",], compacted: true, compactedTokens: 7, },
  },
  auxTrail: [
    {
      id: "aux-1",
      task: "judge",
      role: "auxiliary",
      model: "aux-model",
      provider: "openai",
      latencyMs: 120,
      success: true,
      promptTokens: 5,
      completionTokens: 2,
      transport: "decision",
      errorCategory: null,
      createdAt: "2026-12-31T10:00:02.200Z",
    },
    {
      id: "aux-2",
      task: "safety",
      role: "auxiliary",
      model: "aux-model",
      provider: "openai",
      latencyMs: 40,
      success: false,
      promptTokens: 0,
      completionTokens: 0,
      transport: null,
      errorCategory: "timeout",
      createdAt: "2026-12-31T10:00:03.000Z",
    },
  ],
  auxTruncated: false,
  correlation: {
    traceId: "chat-1:msg-target",
    attemptIds: ["att-1",],
    toolCallIds: [],
    auxEventIds: ["aux-1", "aux-2",],
  },
};

beforeEach(() => {
  calls = [];
  nextResponse = () => Promise.resolve(Response.json(TRACE,),);
  stubFetch();
},);

afterEach(() => {
  globals.apiFetch = originalFetch;
},);

afterAll(() => {
  globals.apiFetch = originalFetch;
},);

describe("chatTraceInspector", () => {
  test("loads the bounded trace and renders model, usage, layers, attempts, and aux trail", async () => {
    const inspector = chatTraceInspector();
    await inspector.openTrace("chat 1/2", "msg-target",);

    expect(calls,).toEqual([{ url: "/api/v1/chats/chat%201%2F2/trace/msg-target", method: "GET", },],);
    expect(inspector.open,).toBe(true,);
    expect(inspector.loading,).toBe(false,);
    expect(inspector.error,).toBeNull();
    expect(inspector.trace?.traceId,).toBe("chat-1:msg-target",);
    expect(inspector.trace?.attempts.map((a,) => a.status),).toEqual(["failed",],);
    expect(inspector.trace?.layerTrace?.sections.map((s,) => s.name),).toEqual(["system", "history",],);
    expect(inspector.trace?.auxTrail.map((a,) => a.errorCategory),).toEqual([null, "timeout",],);

    expect(inspector.view?.modelLabel,).toBe("gpt-test · openai",);
    expect(inspector.view?.targetStatus,).toBe("confirmed",);
    expect(inspector.view?.usageLabel,).toContain("Prompt 60 / Completion 20 / Total 80 across 3 attempt(s)",);
    expect(inspector.view?.usageLabel,).toContain("message total 1887",);
    expect(inspector.view?.latencyLabel,).toBe("320 ms",);
    expect(inspector.view?.layerLabel,).toBe("2 section(s) · compacted yes · dropped 3 tokens",);
    expect(inspector.view?.auxLabel,).toBe("2 aux call(s) · 1 failed",);
    expect(inspector.view?.attemptsLabel,).toBe("1 attempt(s)",);
    expect(inspector.view?.truncated,).toBe(false,);

    inspector.closeTrace();
    expect(inspector.open,).toBe(false,);
    expect(inspector.trace,).toBeNull();
    expect(inspector.view,).toBeNull();
  });

  test("exposes an error and clears trace on non-OK response", async () => {
    nextResponse = () => Promise.resolve(Response.json({ error: "Forbidden", }, { status: 403, },),);
    const inspector = chatTraceInspector();
    await inspector.openTrace("chat-1", "msg-target",);

    expect(inspector.open,).toBe(true,);
    expect(inspector.loading,).toBe(false,);
    expect(inspector.trace,).toBeNull();
    expect(inspector.view,).toBeNull();
    expect(inspector.error,).toBe("Forbidden",);

    inspector.dismissError();
    expect(inspector.error,).toBeNull();
  });

  test("exposes an error on malformed payload and thrown network failure", async () => {
    nextResponse = () => Promise.resolve(Response.json({ nope: true, },),);
    const inspector = chatTraceInspector();
    await inspector.openTrace("chat-1", "msg-target",);
    expect(inspector.error,).toBe("Malformed trace response",);
    expect(inspector.loading,).toBe(false,);

    nextResponse = () => Promise.reject(new Error("network down",),);
    await inspector.openTrace("chat-1", "msg-target",);
    expect(inspector.error,).toBe("network down",);
    expect(inspector.loading,).toBe(false,);
    expect(inspector.trace,).toBeNull();
  });

  test("rejects empty ids without fetching", async () => {
    const inspector = chatTraceInspector();
    await inspector.openTrace("", "msg-target",);
    expect(calls.length,).toBe(0,);
    expect(inspector.error,).toBe("chatId and messageId are required",);
    expect(inspector.loading,).toBe(false,);
  });

  test("ignores a stale response after a newer load starts", async () => {
    const resolvers: ((value: Response,) => void)[] = [];
    nextResponse = () =>
      new Promise<Response>((resolve,) => {
        resolvers.push(resolve,);
      },);

    const inspector = chatTraceInspector();
    const first = inspector.openTrace("chat-1", "msg-target",);
    const second = inspector.openTrace("chat-2", "msg-target-2",);
    await Promise.resolve();
    expect(resolvers.length,).toBe(2,);

    const secondTrace: ChatTraceData = {
      ...TRACE,
      traceId: "chat-2:msg-target-2",
      chatId: "chat-2",
      targetMessageId: "msg-target-2",
    };

    resolvers[1]!(Response.json(secondTrace,),);
    await Promise.resolve();
    resolvers[0]!(Response.json(TRACE,),);
    await Promise.all([first, second,],);

    expect(inspector.trace?.traceId,).toBe("chat-2:msg-target-2",);
    expect(inspector.chatId,).toBe("chat-2",);
    expect(inspector.error,).toBeNull();
  });
});
