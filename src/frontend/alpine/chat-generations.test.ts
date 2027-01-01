import { afterAll, beforeAll, expect, mock, test, vi, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import type { TranslationMap, } from "../i18n";
import { chatActions, } from "./chat-actions";
import { chatGenerationPolling, } from "./chat-generation-polling";
import { chatGenerations, } from "./chat-generations";
import { chatPendingMessage, } from "./chat-pending-message";
import { SANITIZE_CONFIG, } from "./chat-utils/sanitize";
import { createLogger, } from "./logger";
import type { ChatState, } from "./types";

describeOrSkip("chatActions utility functions", () => {
  describeOrSkip("formattedGenerationTime", () => {
    test("returns empty string for undefined", () => {
      expect(chatActions.formattedGenerationTime!(undefined,),).toBe("",);
    });

    test("returns empty string for null", () => {
      expect(chatActions.formattedGenerationTime!(null as unknown as number,),).toBe("",);
    });

    test("returns ms for values under 1000", () => {
      expect(chatActions.formattedGenerationTime!(0,),).toBe("",);
      expect(chatActions.formattedGenerationTime!(500,),).toBe("500ms",);
      expect(chatActions.formattedGenerationTime!(999,),).toBe("999ms",);
    });

    test("returns seconds for values under 60000", () => {
      expect(chatActions.formattedGenerationTime!(1000,),).toBe("1.0s",);
      expect(chatActions.formattedGenerationTime!(5000,),).toBe("5.0s",);
      expect(chatActions.formattedGenerationTime!(30_000,),).toBe("30.0s",);
      expect(chatActions.formattedGenerationTime!(59_999,),).toBe("60.0s",);
    });

    test("returns minutes for values 60000 and above", () => {
      expect(chatActions.formattedGenerationTime!(60_000,),).toBe("1.0m",);
      expect(chatActions.formattedGenerationTime!(120_000,),).toBe("2.0m",);
      expect(chatActions.formattedGenerationTime!(3_600_000,),).toBe("60.0m",);
    });
  },);

  describeOrSkip("formattedTokensPerSecond", () => {
    test("returns empty string for undefined message", () => {
      expect(chatActions.formattedTokensPerSecond!({},),).toBe("",);
    });

    test("returns empty string for message without metrics", () => {
      expect(chatActions.formattedTokensPerSecond!({},),).toBe("",);
    });

    test("uses tokens_per_second when available", () => {
      const result = chatActions.formattedTokensPerSecond!({ tokens_per_second: 42.5, },);
      expect(result,).toBe("42.5 t/s",);
    });

    test("calculates t/s from generation_time_ms and token_count_total", () => {
      const result = chatActions.formattedTokensPerSecond!({
        generation_time_ms: 1000,
        token_count_total: 100,
      },);

      expect(result,).toBe("100.0 t/s",);
    });

    test("returns empty string when calculation values missing", () => {
      const result = chatActions.formattedTokensPerSecond!({ generation_time_ms: 1000, },);
      expect(result,).toBe("",);
    });
  },);

  describeOrSkip("statsLine", () => {
    test("returns empty string for empty message", () => {
      expect(chatActions.statsLine!({},),).toBe("",);
    });

    test("includes model_id", () => {
      const result = chatActions.statsLine!({ model_id: "gpt-4", },);
      expect(result,).toBe("gpt-4",);
    });

    test("includes provider", () => {
      const result = chatActions.statsLine!({ model_id: "gpt-4", provider: "openai", },);
      expect(result,).toBe("gpt-4 · openai",);
    });

    test("includes formatted generation time", () => {
      const result = chatActions.statsLine!({ model_id: "gpt-4", generation_time_ms: 5000, },);
      expect(result,).toContain("gpt-4",);
      expect(result,).toContain("5.0s",);
    });

    test("includes token count", () => {
      const result = chatActions.statsLine!({ model_id: "gpt-4", token_count_total: 150, },);
      expect(result,).toContain("gpt-4",);
      expect(result,).toContain("150t",);
    });

    test("includes tokens per second", () => {
      const result = chatActions.statsLine!({ model_id: "gpt-4", tokens_per_second: 30, },);
      expect(result,).toContain("gpt-4",);
      expect(result,).toContain("30.0 t/s",);
    });

    test("includes all fields when present", () => {
      const result = chatActions.statsLine!({
        model_id: "gpt-4",
        provider: "openai",
        generation_time_ms: 5000,
        token_count_total: 150,
        tokens_per_second: 30,
      },);

      expect(result,).toBe("gpt-4 · openai · 5.0s · 150t · 30.0 t/s",);
    });

    test("handles missing optional fields", () => {
      const result = chatActions.statsLine!({
        model_id: "gpt-4",
        token_count_total: 150,
      },);

      expect(result,).toBe("gpt-4 · 150t",);
    });
  },);
},);

/** Minimal host exercising `sendWithPreferredMode` without a server. */
function buildPreferredModeHost(stream: boolean,) {
  const calls: string[] = [];
  return {
    calls,
    activeChat: "chat-1",
    isGenerating: false,
    _streamResponses: stream,
    getStreamPreference(_chatId: string,) {
      return stream;
    },
    connectGenerationSSE(chatId: string,) {
      calls.push(`sse:${chatId}`,);
    },
    async checkGenerationStatus(_chatId: string,) {
      calls.push("status",);
    },
    async loadMessages() {
      calls.push("messages",);
    },
  };
}

describeOrSkip("sendWithPreferredMode", () => {
  test("streaming on connects SSE without polling", async () => {
    const host = buildPreferredModeHost(true,);
    await chatGenerationPolling.sendWithPreferredMode!.call(host as unknown as ChatState, "chat-1",);
    expect(host.calls,).toEqual(["sse:chat-1",],);
  });

  test("streaming off polls status then reloads without EventSource", async () => {
    const host = buildPreferredModeHost(false,);
    let done = false;
    await chatGenerationPolling.sendWithPreferredMode!.call(host as unknown as ChatState, "chat-1", () => {
      done = true;
    },);

    expect(host.calls[0],).toBe("status",);
    expect(host.calls,).toContain("messages",);
    expect(host.calls.join(" ",),).not.toContain("sse:",);
    expect(done,).toBe(true,);
  });

  test("switching chats mid-poll drops stale state writes and reloads", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();

    try {
      const host = genHost();
      host._streamResponses = false;

      const resolveStatus: ((res: Response,) => void)[] = [];
      genHandler = () => {
        const gate = Promise.withResolvers<Response>();
        resolveStatus.push(gate.resolve,);
        return gate.promise;
      };

      // Each poll iteration awaits the fetch mock and a streamed body read,
      // so drain generously instead of counting exact microtasks.
      const settle = async () => {
        for (let i = 0; i < 20; i++) { await Promise.resolve(); }
      };

      let done = false;
      const pending = chatGenerationPolling.sendWithPreferredMode!.call(
        asState(host,),
        "chat-1",
        () => {
          done = true;
        },
      );

      await settle();
      expect(resolveStatus.length,).toBe(1,);

      resolveStatus[0]!(jsonRes({
        isActive: true,
        attemptId: "a1",
        generation: { attemptId: "a1", status: "running", elapsedMs: 2000, chunksReceived: 2, charsReceived: 50, },
      },),);

      await settle();
      expect(host.activeAttemptId,).toBe("a1",);
      const detail = host.generationDetail;

      await vi.advanceTimersByTime(1000,);
      await settle();
      expect(resolveStatus.length,).toBe(2,);

      host.activeChat = "chat-2";
      resolveStatus[1]!(jsonRes({ isActive: false, attemptId: "a2", },),);

      await settle();
      await pending;

      expect(host.activeAttemptId,).toBe("a1",);
      expect(host.generationDetail,).toBe(detail,);
      expect(host.loads,).toEqual([],);
      expect(done,).toBe(false,);

      await vi.advanceTimersByTime(30_000,);
      expect(resolveStatus.length,).toBe(2,);
    } finally {
      vi.useRealTimers();
      genHandler = null;
    }
  });
},);

// ── Generation SSE lifecycle (stale-guard + status poll + cancel) ──
let genHandler: ((url: string,) => Response | Promise<Response>) | null = null;
const apiCalls: { url: string; init?: RequestInit }[] = [];
// Hoisted: chat-generations binds the stubbed apiFetch for the tests below.
if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, init?: RequestInit,) => {
      apiCalls.push({ url, init, },);
      if (genHandler) { return genHandler(url,); }
      return new Response("{}", { status: 200, },);
    },
  }),);
}

function jsonRes(body: unknown, status = 200,): Response {
  return new Response(JSON.stringify(body,), { status, },);
}

type Listener = (event: { data: string; lastEventId?: string },) => void;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  listeners = new Map<string, Listener[]>();
  closed = false;
  readyState = FakeEventSource.OPEN;
  constructor(public url: string,) {
    FakeEventSource.instances.push(this,);
  }
  addEventListener(type: string, cb: Listener,) {
    const list = this.listeners.get(type,) ?? [];
    list.push(cb,);
    this.listeners.set(type, list,);
  }
  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
  emit(type: string, data = "", lastEventId = "",) {
    for (const cb of this.listeners.get(type,) ?? []) { cb({ data, lastEventId, },); }
  }
}

interface GenHost {
  activeChat: string | null;
  _streamResponses?: boolean;
  checkGenerationStatus(chatId: string,): Promise<void>;
  isGenerating: boolean;
  activeAttemptId: string | null;
  generationDetail: unknown;
  generationLabel: string;
  _generationEventSource: FakeEventSource | null;
  _streamContent: string;
  _streamToolCalls: string[];
  _jobStatusLine: string;
  _generationProgressLine: string;
  _generationProgressPreview: string | null;
  pendingMessage: { askId: string; question: string; createdAt: string } | null;
  pendingMessageAnswer: string;
  applyPendingMessageState(raw: string,): void;
  toasts: unknown[];
  loads: string[];
  $dispatch?(event: string, detail: unknown,): void;
  loadMessages(): Promise<void>;
  fireAutoQuickReplies(kind: string,): Promise<void>;
  renderStreamContainer(): void;
  _cleanupSSE(): void;
}

function genHost(): GenHost {
  const host: GenHost = {
    activeChat: "chat-1",
    isGenerating: false,
    activeAttemptId: null,
    generationDetail: null,
    generationLabel: "",
    _generationEventSource: null,
    _streamContent: "",
    _streamToolCalls: [],
    _jobStatusLine: "",
    _generationProgressLine: "",
    _generationProgressPreview: null,
    pendingMessage: null,
    pendingMessageAnswer: "",
    applyPendingMessageState: chatPendingMessage.applyPendingMessageState!,
    toasts: [],
    loads: [],
    checkGenerationStatus: chatGenerationPolling.checkGenerationStatus!,
    $dispatch(_event: string, detail: unknown,) {
      host.toasts.push(detail,);
    },
    async loadMessages() {
      host.loads.push("messages",);
    },
    async fireAutoQuickReplies(kind: string,) {
      host.loads.push("auto:" + kind,);
    },
    renderStreamContainer: chatGenerations.renderStreamContainer!,
    _cleanupSSE: chatGenerations._cleanupSSE!,
  };

  return host;
}

function asState(host: GenHost,): ChatState {
  return host as unknown as ChatState;
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve,) => {
    setTimeout(resolve, 0,);
  },);
}

const realEventSource = (globalThis as Record<string, unknown>)["EventSource"];
const realDocument = (globalThis as Record<string, unknown>)["document"];
const realPurify = (globalThis as Record<string, unknown>)["__DOMPurify"];
const realCatalog = globalThis.__localeStrings;
const realSessionStorage = (globalThis as Record<string, unknown>)["sessionStorage"];

/** In-memory sessionStorage stand-in so cursor tests are isolated per test. */
class FakeSessionStorage {
  private store = new Map<string, string>();
  getItem(key: string,): string | null {
    return this.store.get(key,) ?? null;
  }
  setItem(key: string, value: string,): void {
    this.store.set(key, String(value,),);
  }
  removeItem(key: string,): void {
    this.store.delete(key,);
  }
}

let sessionStore = new FakeSessionStorage();

function stubGlobals(container: { innerHTML: string } | null, sanitize?: (html: string,) => string,) {
  (globalThis as Record<string, unknown>)["EventSource"] = FakeEventSource;
  FakeEventSource.instances = [];
  sessionStore = new FakeSessionStorage();
  (globalThis as Record<string, unknown>)["sessionStorage"] = sessionStore;
  if (container && !(container as { replaceChildren?: unknown }).replaceChildren) {
    (container as { replaceChildren?: () => void }).replaceChildren = () => {};
  }

  (globalThis as Record<string, unknown>)["document"] = {
    querySelector: () => container,
    createElement: () => ({ textContent: "", }),
  };

  if (sanitize) {
    (globalThis as Record<string, unknown>)["__DOMPurify"] = { sanitize, };
  } else {
    delete (globalThis as Record<string, unknown>)["__DOMPurify"];
  }
}

beforeAll(() => {
  createLogger({ level: "error", },);
  globalThis.__localeStrings = {
    status: {
      characterResponding: "Character is responding...",
      generatingProgress: "Generating{elapsed}{chars}",
      generationElapsed: " ({seconds}s)",
      generationChars: " · {count} chars",
    },
  } as TranslationMap;
},);

afterAll(() => {
  (globalThis as Record<string, unknown>)["EventSource"] = realEventSource;
  (globalThis as Record<string, unknown>)["document"] = realDocument;
  if (realPurify === undefined) {
    delete (globalThis as Record<string, unknown>)["__DOMPurify"];
  } else {
    (globalThis as Record<string, unknown>)["__DOMPurify"] = realPurify;
  }

  if (realSessionStorage === undefined) {
    delete (globalThis as Record<string, unknown>)["sessionStorage"];
  } else {
    (globalThis as Record<string, unknown>)["sessionStorage"] = realSessionStorage;
  }

  genHandler = null;
  globalThis.__localeStrings = realCatalog;
},);

describeOrSkip("connectGenerationSSE", () => {
  test("streams updates and tool calls into the container", () => {
    const container = { innerHTML: "", };
    const seen: string[] = [];
    stubGlobals(container, (html,) => {
      seen.push(html,);
      return "clean:" + html;
    },);

    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    expect(host.isGenerating,).toBe(true,);
    const es = FakeEventSource.instances[0]!;
    expect(es.url,).toBe("/api/v1/generation/stream/chat-1",);
    es.emit("stream-update", "hello",);
    expect(host._streamContent,).toBe("hello",);
    expect(host.activeAttemptId,).toBe("chat-1",);
    es.emit("tool_call", "tc-1",);
    expect(host._streamToolCalls,).toEqual(["tc-1",],);
    expect(container.innerHTML,).toBe("clean:tc-1hello",);
    expect(seen.length,).toBeGreaterThan(0,);
  });

  test("pending_message:changed drives the composer banner", () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;
    const frame = {
      chatId: "chat-1",
      pending: { askId: "a1", question: "Which path?", createdAt: "2026-12-13T00:00:00.000Z", },
    };

    es.emit("pending_message:changed", JSON.stringify(frame,),);
    expect(host.pendingMessage?.question,).toBe("Which path?",);

    es.emit("pending_message:changed", JSON.stringify({ chatId: "chat-1", pending: null, },),);
    expect(host.pendingMessage,).toBeNull();
    expect(host.pendingMessageAnswer,).toBe("",);
  });

  test("generation.progress renders percent/stage and a preview only when carried", () => {
    const container = { innerHTML: "", };
    stubGlobals(container, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;

    es.emit(
      "generation.progress",
      JSON.stringify({
        type: "generation.progress",
        promptId: "p1",
        percent: 42,
        stage: "KSampler",
      },),
    );

    expect(host._generationProgressLine,).toBe("42% · KSampler",);
    expect(host._generationProgressPreview,).toBeNull();
    expect(container.innerHTML,).toContain("42% · KSampler",);
    expect(container.innerHTML,).not.toContain("<img",);

    es.emit(
      "generation.progress",
      JSON.stringify({
        type: "generation.progress",
        promptId: "p1",
        percent: null,
        stage: "VAEDecode",
        preview: { assetRef: "/api/v1/assets/a1/raw", },
      },),
    );

    expect(host._generationProgressLine,).toBe("VAEDecode",);
    expect(container.innerHTML,).toContain("<img",);
    expect(container.innerHTML,).toContain("/api/v1/assets/a1/raw",);
  });

  test("done reloads on the current chat", async () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    FakeEventSource.instances[0]!.emit("stream-done",);
    await flush();
    expect(host.isGenerating,).toBe(false,);
    expect(host.loads,).toEqual(["messages", "auto:ai",],);
  });

  test("harness frames render into the stream container", () => {
    const container = { innerHTML: "", };
    stubGlobals(container, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;

    es.emit("harness-chunk", JSON.stringify({ text: "hello <b>world</b>", },),);
    expect(container.innerHTML,).toContain("hello &lt;b&gt;world&lt;/b&gt;",);
    es.emit("harness-thinking", JSON.stringify({ text: "pondering", },),);
    expect(container.innerHTML,).toContain("pondering",);
    es.emit("harness-tool-call", JSON.stringify({ toolCallId: "t1", name: "grep", kind: "search", },),);
    expect(container.innerHTML,).toContain("grep",);
    es.emit("harness-tool-result", JSON.stringify({ toolCallId: "t1", status: "completed", toolError: false, },),);
    expect(container.innerHTML,).toContain("completed",);
    expect(host.isGenerating,).toBe(true,);
  });

  test("harness frames from a superseded stream instance are ignored", () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const superseded = FakeEventSource.instances[0]!;
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const live = FakeEventSource.instances[1]!;
    expect(host._generationEventSource,).toBe(live,);

    superseded.emit("harness-chunk", JSON.stringify({ text: "ghost-text", },), "1",);
    superseded.emit("harness-thinking", JSON.stringify({ text: "ghost-thought", },), "2",);
    superseded.emit("harness-tool-call", JSON.stringify({ name: "ghost-tool", },), "3",);
    superseded.emit("harness-tool-result", JSON.stringify({ status: "ghost-done", },), "4",);

    expect(host._streamContent,).toBe("",);
    expect(host._streamToolCalls,).toEqual([],);
    // A superseded instance must not advance the replay cursor.
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();
  });

  test("replayed harness frames are ignored and fresh ones apply once", () => {
    const container = { innerHTML: "", };
    stubGlobals(container, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;

    es.emit("harness-chunk", JSON.stringify({ text: "first", },), "5",);
    es.emit("harness-chunk", JSON.stringify({ text: "first-replayed", },), "5",);
    expect(host._streamContent,).toBe("first",);

    es.emit("harness-thinking", JSON.stringify({ text: "thought", },), "6",);
    es.emit("harness-thinking", JSON.stringify({ text: "thought-replayed", },), "6",);
    expect(host._streamContent,).toBe('first<div class="harness-thinking">thought</div>',);

    es.emit("harness-tool-call", JSON.stringify({ name: "grep", },), "7",);
    es.emit("harness-tool-call", JSON.stringify({ name: "grep-replayed", },), "7",);
    es.emit("harness-tool-result", JSON.stringify({ status: "completed", },), "8",);
    es.emit("harness-tool-result", JSON.stringify({ status: "completed-replayed", },), "8",);
    expect(host._streamToolCalls,).toEqual([
      '<div class="harness-tool-call">grep</div>',
      '<div class="harness-tool-result">completed</div>',
    ],);

    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBe("8",);
  });

  test("harness-turn-end clears generating state like stream-done", async () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;
    es.emit("harness-chunk", JSON.stringify({ text: "partial", },),);
    es.emit("harness-turn-end", JSON.stringify({ messageId: "m1", stopReason: "end_turn", status: "confirmed", },),);
    expect(es.closed,).toBe(true,);
    expect(host.isGenerating,).toBe(false,);
    expect(host._streamContent,).toBe("",);
    expect(host._streamToolCalls,).toEqual([],);
    await flush();
    expect(host.loads,).toEqual(["messages", "auto:ai",],);
  });

  test("stream-done after harness-turn-end reloads only once", async () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;
    es.emit("harness-turn-end", JSON.stringify({ messageId: "m1", stopReason: "end_turn", status: "confirmed", },),);
    es.emit("stream-done",);
    await flush();
    expect(host.loads,).toEqual(["messages", "auto:ai",],);
  });

  test("stale harness frames and turn-end leave the current chat state untouched", async () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;
    host.isGenerating = true;
    host._streamContent = "existing";
    host._streamToolCalls.push("tc-1",);
    host.activeChat = "chat-2";

    es.emit("harness-chunk", JSON.stringify({ text: "late", },),);
    es.emit("harness-tool-call", JSON.stringify({ name: "late-tool", },),);
    es.emit("harness-turn-end", JSON.stringify({ status: "failed", },),);
    await flush();

    expect(host.isGenerating,).toBe(true,);
    expect(host._streamContent,).toBe("existing",);
    expect(host._streamToolCalls,).toEqual(["tc-1",],);
    expect(host._generationEventSource,).not.toBeNull();
    expect(host.loads,).toEqual([],);
  });

  test("done skips reload after a chat switch (stale guard)", async () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    host.activeChat = "chat-2";
    FakeEventSource.instances[0]!.emit("stream-update", "late",);
    expect(host._streamContent,).toBe("",);
    FakeEventSource.instances[0]!.emit("stream-done",);
    await flush();
    expect(host.loads,).toEqual([],);
    // Stale events must not clean up the stream state a newer chat may own.
    expect(host._generationEventSource,).not.toBeNull();
  });

  test("stale stream-done leaves the current chat state untouched", () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    host.isGenerating = true;
    host.activeAttemptId = "attempt-1";
    host.generationDetail = { id: "a", };
    host._streamContent = "partial";
    host._streamToolCalls.push("tc-1",);
    host.activeChat = "chat-2";

    FakeEventSource.instances[0]!.emit("stream-done",);

    expect(host.isGenerating,).toBe(true,);
    expect(host.activeAttemptId,).toBe("attempt-1",);
    expect(host.generationDetail,).toEqual({ id: "a", },);
    expect(host._streamContent,).toBe("partial",);
    expect(host._streamToolCalls,).toEqual(["tc-1",],);
    expect(host._generationEventSource,).not.toBeNull();
    expect(host.loads,).toEqual([],);
  });

  test("stale stream-error leaves the current chat state untouched", () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    host.isGenerating = true;
    host._streamContent = "partial";
    host._streamToolCalls.push("tc-1",);
    host.activeChat = null;

    FakeEventSource.instances[0]!.emit("stream-error", JSON.stringify({ error: "boom", },),);

    expect(host.isGenerating,).toBe(true,);
    expect(host._streamContent,).toBe("partial",);
    expect(host._streamToolCalls,).toEqual(["tc-1",],);
    expect(host._generationEventSource,).not.toBeNull();
    expect(host.toasts,).toEqual([],);
  });

  test("stream-error toasts and resets", () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    host.isGenerating = true;
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    FakeEventSource.instances[0]!.emit("stream-error", JSON.stringify({ error: "boom", },),);
    expect(host.isGenerating,).toBe(false,);
    expect(host.toasts.length,).toBe(1,);
  });

  test("hard close resets; non-terminal readyState is ignored", () => {
    stubGlobals({ innerHTML: "", }, (html,) => html,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;
    es.readyState = 0;
    es.emit("error",);
    expect(host.isGenerating,).toBe(true,);
    es.readyState = FakeEventSource.CLOSED;
    es.emit("error",);
    expect(host.isGenerating,).toBe(false,);
  });

  test("hard close reconciles with status and reconnects with capped exponential backoff", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();
    apiCalls.length = 0;
    genHandler = () => jsonRes({ isActive: true, attemptId: "a1", lastSeq: 2, generation: null, },);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    try {
      const host = genHost();
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
      expect(FakeEventSource.instances.length,).toBe(1,);

      const closeAndProbe = async () => {
        const es = FakeEventSource.instances[FakeEventSource.instances.length - 1]!;
        es.readyState = FakeEventSource.CLOSED;
        es.emit("error",);
        await settle();
      };

      const delays = [500, 1000, 2000, 4000, 5000,];
      for (const delay of delays) {
        await closeAndProbe();
        expect(host.isGenerating,).toBe(true,);
        const before = FakeEventSource.instances.length;
        await vi.advanceTimersByTime(delay - 1,);
        expect(FakeEventSource.instances.length,).toBe(before,);
        await vi.advanceTimersByTime(1,);
        expect(FakeEventSource.instances.length,).toBe(before + 1,);
      }

      // The next hard close exhausts the attempt cap; no more reconnects.
      await closeAndProbe();
      await vi.advanceTimersByTime(60_000,);
      expect(FakeEventSource.instances.length,).toBe(6,);
      expect(apiCalls.filter((c,) => c.url === "/api/v1/generation/status/chat-1").length,).toBe(6,);
      host._cleanupSSE();
    } finally {
      genHandler = null;
      vi.useRealTimers();
    }
  });

  test("failed status probe restores isGenerating while reconnecting", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();
    apiCalls.length = 0;
    genHandler = () => {
      throw new Error("down",);
    };

    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    try {
      const host = genHost();
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
      const es = FakeEventSource.instances[0]!;
      es.readyState = FakeEventSource.CLOSED;
      es.emit("error",);
      await settle();
      expect(host.isGenerating,).toBe(true,);

      await vi.advanceTimersByTime(500,);
      expect(FakeEventSource.instances.length,).toBe(2,);
      host._cleanupSSE();
    } finally {
      genHandler = null;
      vi.useRealTimers();
    }
  });

  test("inactive status stops reconnecting", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();
    apiCalls.length = 0;
    genHandler = () => jsonRes({ isActive: false, attemptId: null, lastSeq: null, generation: null, },);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    try {
      const host = genHost();
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
      const es = FakeEventSource.instances[0]!;
      es.readyState = FakeEventSource.CLOSED;
      es.emit("error",);
      await settle();

      expect(host.isGenerating,).toBe(false,);
      expect(apiCalls.some((c,) => c.url === "/api/v1/generation/status/chat-1"),).toBe(true,);
      await vi.advanceTimersByTime(10_000,);
      expect(FakeEventSource.instances.length,).toBe(1,);
      expect(host.loads,).toEqual(["messages", "auto:ai",],);
    } finally {
      genHandler = null;
      vi.useRealTimers();
    }
  });

  test("reconnect ignores replayed ids and accepts newer events", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();
    apiCalls.length = 0;
    genHandler = () => jsonRes({ isActive: true, attemptId: "a1", lastSeq: 3, generation: null, },);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    try {
      const host = genHost();
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
      const first = FakeEventSource.instances[0]!;
      first.emit("stream-update", "v1", "1",);
      first.emit("tool_call", "t1", "2",);
      first.readyState = FakeEventSource.CLOSED;
      first.emit("error",);
      await settle();
      await vi.advanceTimersByTime(500,);

      expect(FakeEventSource.instances.length,).toBe(2,);
      const second = FakeEventSource.instances[1]!;
      second.emit("stream-update", "v1", "1",);
      second.emit("tool_call", "t1", "2",);
      expect(host._streamContent,).toBe("v1",);
      expect(host._streamToolCalls,).toEqual(["t1",],);

      second.emit("stream-update", "v3", "3",);
      expect(host._streamContent,).toBe("v3",);
      host._cleanupSSE();
    } finally {
      genHandler = null;
      vi.useRealTimers();
    }
  });

  test("replayed duplicate frames do not reset the reconnect backoff", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();
    apiCalls.length = 0;
    genHandler = () => jsonRes({ isActive: true, attemptId: "a1", lastSeq: 3, generation: null, },);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    try {
      const host = genHost();
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
      const first = FakeEventSource.instances[0]!;
      first.emit("stream-update", "v1", "1",);
      first.readyState = FakeEventSource.CLOSED;
      first.emit("error",);
      await settle();
      await vi.advanceTimersByTime(500,);
      expect(FakeEventSource.instances.length,).toBe(2,);

      const second = FakeEventSource.instances[1]!;
      // A replayed duplicate must not reset the attempt counter.
      second.emit("stream-update", "dup", "1",);
      expect(host._streamContent,).toBe("v1",);
      second.readyState = FakeEventSource.CLOSED;
      second.emit("error",);
      await settle();

      // Second backoff step is 1000ms, not another 500ms.
      await vi.advanceTimersByTime(999,);
      expect(FakeEventSource.instances.length,).toBe(2,);
      await vi.advanceTimersByTime(1,);
      expect(FakeEventSource.instances.length,).toBe(3,);
      host._cleanupSSE();
    } finally {
      genHandler = null;
      vi.useRealTimers();
    }
  });

  test("inactive status still replays missed lastSeq then stops", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();
    apiCalls.length = 0;
    genHandler = () => jsonRes({ isActive: false, attemptId: null, lastSeq: 2, generation: null, },);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    try {
      const host = genHost();
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
      const first = FakeEventSource.instances[0]!;
      first.readyState = FakeEventSource.CLOSED;
      first.emit("error",);
      await settle();
      expect(host.isGenerating,).toBe(false,);

      await vi.advanceTimersByTime(500,);
      expect(FakeEventSource.instances.length,).toBe(2,);
      const second = FakeEventSource.instances[1]!;
      second.emit("stream-update", "final", "2",);

      second.readyState = FakeEventSource.CLOSED;
      second.emit("error",);
      await settle();
      await vi.advanceTimersByTime(10_000,);
      expect(FakeEventSource.instances.length,).toBe(2,);
      host._cleanupSSE();
    } finally {
      genHandler = null;
      vi.useRealTimers();
    }
  });

  test("persists the last sequence per chat in sessionStorage", () => {
    stubGlobals(null,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;

    es.emit("stream-update", "a", "1",);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBe("1",);
    es.emit("stream-update", "duplicate", "1",);
    expect(host._streamContent,).toBe("a",);
    es.emit("tool_call", "t1", "2",);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBe("2",);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-2:lastSeq",),).toBeNull();
    host._cleanupSSE();
  });

  test("seeds the replay cursor from sessionStorage and drops replayed frames", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ isActive: true, attemptId: "a1", lastSeq: 3, generation: null, },);
    sessionStore.setItem("loop-lore:gen:chat:chat-1:lastSeq", "2",);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    await settle();
    const es = FakeEventSource.instances[0]!;

    es.emit("stream-update", "old", "2",);
    es.emit("tool_call", "old-tool", "1",);
    expect(host._streamContent,).toBe("",);
    expect(host._streamToolCalls,).toEqual([],);
    es.emit("stream-update", "new", "3",);
    expect(host._streamContent,).toBe("new",);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBe("3",);
    host._cleanupSSE();
    genHandler = null;
  });

  test("stale persisted cursor after a recreated buffer does not drop fresh ids", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ isActive: false, attemptId: null, lastSeq: null, generation: null, },);
    sessionStore.setItem("loop-lore:gen:chat:chat-1:lastSeq", "9",);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    await settle();
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();

    const es = FakeEventSource.instances[0]!;
    es.emit("stream-update", "fresh", "1",);
    expect(host._streamContent,).toBe("fresh",);
    host._cleanupSSE();
    genHandler = null;
  });

  test("persisted cursor equal to a recreated buffer lastSeq accepts the same id", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ isActive: false, attemptId: null, lastSeq: 2, generation: null, },);
    sessionStore.setItem("loop-lore:gen:chat:chat-1:lastSeq", "2",);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    await settle();
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();

    const es = FakeEventSource.instances[0]!;
    es.emit("stream-update", "fresh-2", "2",);
    expect(host._streamContent,).toBe("fresh-2",);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBe("2",);
    host._cleanupSSE();
    genHandler = null;
  });

  test("reconcile resets a cursor equal to server lastSeq and accepts the same id", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();
    apiCalls.length = 0;
    genHandler = () => jsonRes({ isActive: true, attemptId: "a1", lastSeq: 2, generation: null, },);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    try {
      const host = genHost();
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
      const first = FakeEventSource.instances[0]!;
      first.emit("stream-update", "stale-2", "2",);
      first.readyState = FakeEventSource.CLOSED;
      first.emit("error",);
      await settle();
      expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();

      await vi.advanceTimersByTime(500,);
      expect(FakeEventSource.instances.length,).toBe(2,);
      FakeEventSource.instances[1]!.emit("stream-update", "fresh-2", "2",);
      expect(host._streamContent,).toBe("fresh-2",);
      host._cleanupSSE();
    } finally {
      genHandler = null;
      vi.useRealTimers();
    }
  });

  test("persisted cursor equal to the server lastSeq does not drop the next frame", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ isActive: false, attemptId: null, lastSeq: 2, generation: null, },);
    sessionStore.setItem("loop-lore:gen:chat:chat-1:lastSeq", "2",);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    await settle();

    const es = FakeEventSource.instances[0]!;
    es.emit("stream-update", "fresh", "2",);
    expect(host._streamContent,).toBe("fresh",);
    host._cleanupSSE();
    genHandler = null;
  });

  test("clears the persisted cursor on terminal stream frames", () => {
    stubGlobals(null,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = FakeEventSource.instances[0]!;
    es.emit("stream-update", "a", "1",);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBe("1",);
    es.emit("stream-done",);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();

    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es2 = FakeEventSource.instances[1]!;
    es2.emit("stream-update", "b", "1",);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBe("1",);
    es2.emit("stream-error", JSON.stringify({ error: "boom", },),);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();
  });

  test("server cursor rewind resets the persisted cursor and replays", async () => {
    stubGlobals(null,);
    vi.useFakeTimers();
    apiCalls.length = 0;
    sessionStore.setItem("loop-lore:gen:chat:chat-1:lastSeq", "9",);
    genHandler = () => jsonRes({ isActive: false, attemptId: null, lastSeq: 2, generation: null, },);
    const settle = async () => {
      for (let i = 0; i < 20; i++) { await Promise.resolve(); }
    };

    try {
      const host = genHost();
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
      await settle();
      const first = FakeEventSource.instances[0]!;
      first.readyState = FakeEventSource.CLOSED;
      first.emit("error",);
      await settle();
      expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();

      await vi.advanceTimersByTime(500,);
      expect(FakeEventSource.instances.length,).toBe(2,);
      FakeEventSource.instances[1]!.emit("stream-update", "replayed", "1",);
      expect(host._streamContent,).toBe("replayed",);
      expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBe("1",);
      host._cleanupSSE();
    } finally {
      genHandler = null;
      vi.useRealTimers();
    }
  });
},);

describeOrSkip("checkGenerationStatus", () => {
  test("marks an active attempt with a progress label", async () => {
    stubGlobals(null,);
    genHandler = () =>
      jsonRes({
        isActive: true,
        attemptId: "a1",
        generation: { attemptId: "a1", status: "running", elapsedMs: 2000, chunksReceived: 2, charsReceived: 50, },
      },);

    const host = genHost();
    await chatGenerationPolling.checkGenerationStatus!.call(asState(host,), "chat-1",);
    expect(host.isGenerating,).toBe(true,);
    expect(host.activeAttemptId,).toBe("a1",);
    expect(host.generationLabel,).toContain("Generating",);
  });

  test("active without detail clears the label state", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ isActive: true, attemptId: "a2", },);
    const host = genHost();
    await chatGenerationPolling.checkGenerationStatus!.call(asState(host,), "chat-1",);
    expect(host.isGenerating,).toBe(true,);
    expect(host.generationDetail,).toBeNull();
  });

  test("a finished attempt reloads once", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ isActive: false, },);
    const host = genHost();
    host.activeAttemptId = "a1";
    await chatGenerationPolling.checkGenerationStatus!.call(asState(host,), "chat-1",);
    expect(host.isGenerating,).toBe(false,);
    expect(host.loads,).toEqual(["messages",],);
  });

  test("idle without an attempt stays idle", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ isActive: false, },);
    const host = genHost();
    await chatGenerationPolling.checkGenerationStatus!.call(asState(host,), "chat-1",);
    expect(host.activeAttemptId,).toBeNull();
    expect(host.loads,).toEqual([],);
  });

  test("a failed poll never rejects", async () => {
    stubGlobals(null,);
    genHandler = () => {
      throw new Error("down",);
    };

    const host = genHost();
    await chatGenerationPolling.checkGenerationStatus!.call(asState(host,), "chat-1",);
    expect(host.isGenerating,).toBe(false,);
  });
},);

describeOrSkip("cancelGeneration", () => {
  test("warns without an active chat", async () => {
    stubGlobals(null,);
    const host = genHost();
    host.activeChat = null;
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(host.toasts.length,).toBe(1,);
  });

  test("posts the cancel endpoint for the active chat", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ ok: true, },);
    apiCalls.length = 0;
    const host = genHost();
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    const call = apiCalls.find((c,) => c.url === "/api/v1/generation/cancel");
    expect(call,).toBeDefined();
    expect(call!.init?.method,).toBe("POST",);
    expect(JSON.parse(String(call!.init?.body,),),).toMatchObject({
      chatId: "chat-1",
      reason: "user_cancel",
      source: "user",
    },);
  });

  test("posts the harness turn cancel when a harness turn is active", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ ok: true, },);
    apiCalls.length = 0;
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    FakeEventSource.instances[0]!.emit(
      "harness-turn-started",
      JSON.stringify({ turnId: "turn-42", },),
      "1",
    );

    await chatGenerations.cancelGeneration!.call(asState(host,),);
    const harnessCall = apiCalls.find((c,) => c.url === "/api/v1/harness/turns/turn-42/cancel");
    expect(harnessCall,).toBeDefined();
    expect(harnessCall!.init?.method,).toBe("POST",);
    expect(JSON.parse(String(harnessCall!.init?.body,),),).toMatchObject({
      chatId: "chat-1",
      turnId: "turn-42",
      reason: "user_cancel",
      source: "user",
    },);

    expect(apiCalls.some((c,) => c.url === "/api/v1/generation/cancel"),).toBe(true,);
    // Tracking is cleared by Stop: a second cancel does not repost it.
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(apiCalls.filter((c,) => c.url === "/api/v1/harness/turns/turn-42/cancel").length,).toBe(1,);
  });

  test("skips the harness turn cancel when no harness turn is active", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ ok: true, },);
    apiCalls.length = 0;
    const host = genHost();
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(apiCalls.some((c,) => c.url.includes("/harness/",)),).toBe(false,);
    expect(apiCalls.some((c,) => c.url === "/api/v1/generation/cancel"),).toBe(true,);
  });

  test("clears flags on acknowledgement", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ ok: true, },);
    const host = genHost();
    host.isGenerating = true;
    host.activeAttemptId = "a1";
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(host.isGenerating,).toBe(false,);
    expect(host.activeAttemptId,).toBeNull();
    expect(host.toasts.length,).toBe(1,);
  });

  test("closes the EventSource on acknowledgement", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ ok: true, },);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const es = host._generationEventSource!;
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(es.closed,).toBe(true,);
    expect(host._generationEventSource,).toBeNull();
    expect(host.isGenerating,).toBe(false,);
  });

  test("resets state and closes the stream on error response", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ ok: false, error: "nope", },);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    host.activeAttemptId = "a1";
    const es = host._generationEventSource!;
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(host.isGenerating,).toBe(false,);
    expect(host.activeAttemptId,).toBeNull();
    expect(es.closed,).toBe(true,);
    expect(host.toasts.length,).toBe(1,);
  });

  test("resets state in finally and closes the stream when the request throws", async () => {
    stubGlobals(null,);
    genHandler = () => {
      throw new Error("down",);
    };

    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    host.activeAttemptId = "a1";
    const es = host._generationEventSource!;
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(host.isGenerating,).toBe(false,);
    expect(host.activeAttemptId,).toBeNull();
    expect(es.closed,).toBe(true,);
    expect(host._generationEventSource,).toBeNull();
    expect(host.toasts.length,).toBe(1,);
  });

  test("network toast on throw", async () => {
    stubGlobals(null,);
    genHandler = () => {
      throw new Error("down",);
    };

    const host = genHost();
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(host.toasts.length,).toBe(1,);
  });

  test("clears the cursor of the cancelled chat even when the user switches chats mid-request", async () => {
    stubGlobals(null,);
    const host = genHost();
    sessionStore.setItem("loop-lore:gen:chat:chat-1:lastSeq", "7",);
    sessionStore.setItem("loop-lore:gen:chat:chat-2:lastSeq", "3",);
    genHandler = () => {
      host.activeChat = "chat-2";
      return jsonRes({ ok: true, },);
    };

    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-2:lastSeq",),).toBe("3",);
  });

  test("leaves the switched-to chat stream state intact when the user switches chats mid-request", async () => {
    stubGlobals(null,);
    const host = genHost();
    const bStream = new FakeEventSource("/api/v1/generation/stream/chat-2",);
    genHandler = () => {
      host.activeChat = "chat-2";
      host.isGenerating = true;
      host.activeAttemptId = "b-attempt";
      host._generationEventSource = bStream;
      return jsonRes({ ok: true, },);
    };

    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(host.isGenerating,).toBe(true,);
    expect(host.activeAttemptId,).toBe("b-attempt",);
    expect(bStream.closed,).toBe(false,);
    expect(host._generationEventSource,).toBe(bStream,);
  });

  test("does not tear down another chat stream after switching A -> B -> A", async () => {
    stubGlobals(null,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    const aStream = FakeEventSource.instances[0]!;
    host.activeChat = "chat-2";
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-2",);
    const bStream = FakeEventSource.instances[1]!;
    host.isGenerating = true;
    host.activeAttemptId = "b-attempt";
    host.activeChat = "chat-1";
    genHandler = () => jsonRes({ ok: true, },);

    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(aStream.closed,).toBe(true,);
    expect(bStream.closed,).toBe(false,);
    expect(host.isGenerating,).toBe(true,);
    expect(host.activeAttemptId,).toBe("b-attempt",);
    expect(host._generationEventSource,).toBe(bStream,);
  });

  test("leaves the newly active chat's stream untouched when the user switches mid-cancel", async () => {
    stubGlobals(null,);
    const host = genHost();
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    genHandler = () => {
      host.activeChat = "chat-2";
      chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-2",);
      host.activeAttemptId = "b-attempt";
      return jsonRes({ ok: true, },);
    };

    await chatGenerations.cancelGeneration!.call(asState(host,),);

    const streamB = FakeEventSource.instances[FakeEventSource.instances.length - 1]!;
    expect(host.isGenerating,).toBe(true,);
    expect(host.activeAttemptId,).toBe("b-attempt",);
    expect(streamB.closed,).toBe(false,);
    expect(host._generationEventSource,).toBe(streamB,);
    host._cleanupSSE();
  });

  test("clears the persisted cursor so a fresh generation replays from id 1", async () => {
    stubGlobals(null,);
    genHandler = () => jsonRes({ ok: true, },);
    sessionStore.setItem("loop-lore:gen:chat:chat-1:lastSeq", "7",);
    const host = genHost();
    await chatGenerations.cancelGeneration!.call(asState(host,),);
    expect(sessionStore.getItem("loop-lore:gen:chat:chat-1:lastSeq",),).toBeNull();

    genHandler = null;
    chatGenerations.connectGenerationSSE!.call(asState(host,), "chat-1",);
    FakeEventSource.instances[0]!.emit("stream-update", "fresh", "1",);
    expect(host._streamContent,).toBe("fresh",);
    host._cleanupSSE();
  });
},);

describeOrSkip("renderStreamContainer", () => {
  test("no-ops without a container", () => {
    stubGlobals(null, (html,) => html,);
    const host = genHost();
    host._streamContent = "hi";
    chatGenerations.renderStreamContainer!.call(asState(host,),);
  });

  test("hostile stream content is sanitized with the shared config before innerHTML", () => {
    const hostile = "<img src=x onerror=alert(1)><script>alert(2)</script>" +
      '<a href="javascript:alert(3)">c</a>';

    const calls: { html: string; config?: unknown }[] = [];
    const container = { innerHTML: "", };
    stubGlobals(container, (html: string, config?: unknown,) => {
      calls.push({ html, config, },);
      // Reference strip mirroring DOMPurify's allowlist effect on the hostile probes.
      return html
        .replace(/<script[\s\S]*?<\/script>/gi, "",)
        .replace(/<img[^>]*onerror[^>]*>/gi, "",)
        .replace(/href="javascript:[^"]*"/gi, "",);
    },);

    const host = genHost();
    host._streamContent = hostile;
    chatGenerations.renderStreamContainer!.call(asState(host,),);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.config,).toBe(SANITIZE_CONFIG,);
    expect(container.innerHTML,).not.toContain("<script",);
    expect(container.innerHTML,).not.toContain("onerror=",);
    expect(container.innerHTML,).not.toContain("javascript:",);
  });

  test("sanitizes full HTML (including status line) when DOMPurify is available", () => {
    const container = { innerHTML: "", replaceChildren: () => {}, };
    const seen: { html: string; config: unknown }[] = [];
    stubGlobals(container,);
    (globalThis as Record<string, unknown>)["__DOMPurify"] = {
      sanitize: (html: string, config: unknown,) => {
        seen.push({ html, config, },);
        return "sanitized:" + html;
      },
    };

    const host = genHost();
    host._streamContent = "<img src=x onerror=alert(1)>";
    host._streamToolCalls = ["<div>tool</div>",];
    host._jobStatusLine = "running step 2";
    chatGenerations.renderStreamContainer!.call(asState(host,),);

    expect(seen.length,).toBe(1,);
    expect(seen[0]!.html,).toBe(
      '<div class="job-status-line">⚙ running step 2</div><div>tool</div><img src=x onerror=alert(1)>',
    );

    expect(seen[0]!.config,).toBeTruthy(); // SANITIZE_CONFIG passed
    expect(container.innerHTML,).toBe("sanitized:" + seen[0]!.html,);
  });

  test("falls back to plain text when sanitizer is missing (no raw innerHTML)", () => {
    const added: unknown[] = [];
    const container = {
      innerHTML: "old",
      replaceChildren: (...kids: unknown[]) => {
        added.push(...kids,);
      },
    };

    stubGlobals(container,);
    const host = genHost();
    host._streamContent = "<b>hi</b>";
    host._jobStatusLine = "<script>bad</script>";
    chatGenerations.renderStreamContainer!.call(asState(host,),);

    // No raw HTML write; content rendered as text via <pre> (tags not interpreted).
    expect(container.innerHTML,).toBe("old",);
    expect(added.length,).toBe(1,);
    const pre = added[0] as { textContent: string };
    expect(pre.textContent,).toBe(
      '<div class="job-status-line">⚙ <script>bad</script></div><b>hi</b>',
    );
  });
},);

describeOrSkip("cleanupSSE", () => {
  test("closes and clears stream state", () => {
    stubGlobals(null,);
    const host = genHost();
    const es = new FakeEventSource("x",);
    host._generationEventSource = es;
    host._streamToolCalls = ["tc",];
    host._streamContent = "buf";
    chatGenerations._cleanupSSE!.call(asState(host,),);
    expect(es.closed,).toBe(true,);
    expect(host._generationEventSource,).toBeNull();
    expect(host._streamToolCalls,).toEqual([],);
    expect(host._streamContent,).toBe("",);
  });
},);

describeOrSkip("generation poll chat-switch guard", () => {
  test("checkGenerationStatus leaves the new chat untouched after a switch", async () => {
    stubGlobals(null,);
    genHandler = () =>
      jsonRes({
        isActive: true,
        attemptId: "a1",
        generation: { attemptId: "a1", status: "running", elapsedMs: 2000, chunksReceived: 2, charsReceived: 50, },
      },);

    const host = genHost();
    const pending = chatGenerationPolling.checkGenerationStatus!.call(asState(host,), "chat-1",);
    host.activeChat = "chat-2";
    await pending;
    expect(host.isGenerating,).toBe(false,);
    expect(host.activeAttemptId,).toBeNull();
    expect(host.generationDetail,).toBeNull();
    expect(host.loads,).toEqual([],);
  });

  test("sendWithPreferredMode aborts when the active chat changes mid-poll", async () => {
    const host = buildPreferredModeHost(false,);
    let done = false;
    host.checkGenerationStatus = async () => {
      host.calls.push("status",);
      host.isGenerating = true;
      host.activeChat = "chat-2";
    };

    await chatGenerationPolling.sendWithPreferredMode!.call(host as unknown as ChatState, "chat-1", () => {
      done = true;
    },);

    expect(host.calls.filter((c,) => c === "status"),).toHaveLength(1,);
    expect(host.calls,).not.toContain("messages",);
    expect(done,).toBe(false,);
  });
},);
