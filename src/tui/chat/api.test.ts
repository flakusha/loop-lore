// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for tui/chat/api.ts — handleSend / loadMessages contract coverage.
 * Global fetch is stubbed; no network is touched.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { rmSync, } from "node:fs";
import { join, } from "node:path";
import { TUI_DEFAULTS, } from "../../config/sections/tui";
import { resetAgeGateCache, } from "./age-consent";
import {
  cancelGeneration,
  fetchJson,
  loadCommands,
  loadEarlierMessages,
  loadMessages,
  uploadVoiceNote,
} from "./api";
import { handleSend, } from "./send";
import type { ActiveSend, ChatHost, ChatMessage, } from "./types";

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

const originalFetch = globalThis.fetch;

/** No-op repaint stub: the dispatcher calls `requestRender()` in
 * `handleSend`'s finally block; the real renderer is never exercised here
 * (the test env is non-TTY) — a minimal object suffices. */
function makeRequestRender(): ChatHost["requestRender"] {
  return () => {};
}

/** Marker key on `globalThis` to surface the most recent captured request
 * back to the calling test without threading through function args. */
const CAPTURE_KEY = "__tui_chat_captured__" as const;

interface CaptureGlobal {
  [CAPTURE_KEY]?: Captured[];
}

/** Type cast used only for stubbing widget refs and fetch in tests
 * — the test environment is non-TTY and the actual widget instances are
 * never exercised; only the dispatcher module's branching on host's plain
 * data fields matters here. */
type StubFetch = ((...args: never[]) => unknown) | ((...args: never[]) => Promise<unknown>);

function setFetch(stub: StubFetch,): void {
  globalThis.fetch = stub as unknown as typeof fetch;
}

interface HostExtras {
  showErrorMessages: string[];
  addedMessages: ChatMessage[];
  /** One entry per `setMessages` call: the pages the dispatcher handed the list. */
  rendered: ChatMessage[][];
  /** Every page prepended above the transcript, one entry per call. */
  prepended: ChatMessage[][];
}

/** Minimal ChatHost stub. Blessed types are cast via `as unknown as …`
 * since the test environment is non-TTY; the dispatcher module only
 * branches on host's plain-data fields (chatId, sessionToken, isSending) and
 * drives the list through the callbacks. */
function makeHost(overrides: Partial<ChatHost> = {},): ChatHost & HostExtras {
  const showErrorMessages: string[] = [];
  const addedMessages: ChatMessage[] = [];
  const rendered: ChatMessage[][] = [];
  const prepended: ChatMessage[][] = [];
  const host: ChatHost & HostExtras = {
    requestRender: makeRequestRender(),
    chatId: "chat-1",
    messages: [],
    isSending: false,
    sessionToken: undefined,
    sendTimeoutMs: TUI_DEFAULTS.sendTimeoutMs,
    addMessage(message: ChatMessage,) {
      addedMessages.push(message,);
    },
    setMessages(messages: ChatMessage[],) {
      rendered.push(messages,);
    },
    prependMessages(messages: ChatMessage[],) {
      prepended.push(messages,);
    },
    scrollToBottom() {/* no-op */},
    showTyping() {/* no-op */},
    hideTyping() {/* no-op */},
    showError(message: string,) {
      showErrorMessages.push(message,);
    },
    showErrorMessages,
    addedMessages,
    rendered,
    prepended,
    ...overrides,
  };

  return host;
}

/** Flatten a `HeadersInit` into a plain record. Bun's `Headers` global does
 * not expose `.entries()` at the type level under `tsconfig.backend.json`
 * (BunHeadersOverride narrows the DOM interface), so we read whichever
 * shape the caller passed instead of going through `new Headers(...).entries()`. */
function headersToRecord(init: HeadersInit | undefined,): Record<string, string> {
  if (!init) { return {}; }
  if (init instanceof Headers) {
    const out: Record<string, string> = {};
    init.forEach((value, key,) => {
      out[key] = value;
    },);

    return out;
  }

  if (Array.isArray(init,)) {
    const out: Record<string, string> = {};
    for (const [key, value,] of init) { out[key] = value; }
    return out;
  }

  return { ...init, };
}

const AGE_GATE_STATUS_URL = "/api/v1/age-gate/status";

/** The pre-send status probe answers a permissive gate without consuming a sequence step. */
function ageGateStatusResponse(): Response {
  return new Response(JSON.stringify({ isEnabled: false, hasPassed: true, },), {
    status: 200,
    headers: { "Content-Type": "application/json", },
  },);
}

function stubFetchJson(status: number, payload: unknown,): void {
  setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
    recordRequest(url, init,);
    if (String(url,).includes(AGE_GATE_STATUS_URL,)) { return ageGateStatusResponse(); }
    return new Response(JSON.stringify(payload,), {
      status,
      headers: { "Content-Type": "application/json", },
    },);
  },);
}

/** Answer successive calls with successive payloads; the last one repeats. */
function stubFetchJsonSequence(status: number, payloads: unknown[],): void {
  let call = 0;
  setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
    recordRequest(url, init,);
    if (String(url,).includes(AGE_GATE_STATUS_URL,)) { return ageGateStatusResponse(); }
    const payload = payloads[Math.min(call, payloads.length - 1,)];
    call++;
    return new Response(JSON.stringify(payload,), {
      status,
      headers: { "Content-Type": "application/json", },
    },);
  },);
}

function recordRequest(url: string | URL | Request, init: RequestInit | undefined,): void {
  const log = (globalThis as CaptureGlobal)[CAPTURE_KEY] ?? [];
  log.push({
    url: String(url,),
    method: (init?.method ?? "GET").toUpperCase(),
    headers: headersToRecord(init?.headers,),
    body: typeof init?.body === "string" ? init?.body : "",
  },);

  (globalThis as CaptureGlobal)[CAPTURE_KEY] = log;
}

function getCaptured(): Captured {
  const cap = allCaptured().at(-1,);
  if (!cap) { throw new Error("No captured request — fetch stub was not invoked",); }
  return cap;
}

/** Every request the stub saw, oldest first. */
function allCaptured(): Captured[] {
  return (globalThis as CaptureGlobal)[CAPTURE_KEY] ?? [];
}

/** Run `body` with LOOP_LORE_LOCALE set to `locale` (undefined = unset), then restore it. */
async function withLocale(locale: string | undefined, body: () => Promise<void>,): Promise<void> {
  const previous = process.env.LOOP_LORE_LOCALE;
  if (locale === undefined) {
    delete process.env.LOOP_LORE_LOCALE;
  } else {
    process.env.LOOP_LORE_LOCALE = locale;
  }

  try {
    await body();
  } finally {
    if (previous === undefined) {
      delete process.env.LOOP_LORE_LOCALE;
    } else {
      process.env.LOOP_LORE_LOCALE = previous;
    }
  }
}

function fetchMustNotBeCalled(): StubFetch {
  return () => {
    throw new Error("fetch must not be called",);
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete (globalThis as CaptureGlobal)[CAPTURE_KEY];
  resetAgeGateCache();
},);

describe("handleSend", () => {
  it("shows an error and returns without sending when no chatId is set", async () => {
    const host = makeHost({ chatId: null, },);
    setFetch(fetchMustNotBeCalled(),);
    await handleSend(host, "hello",);
    expect(host.showErrorMessages,).toEqual(["No active chat. Press F1 to pick one, or create a chat first.",],);
  });

  it("returns without sending when isSending is already true", async () => {
    const host = makeHost({ isSending: true, },);
    setFetch(fetchMustNotBeCalled(),);
    await handleSend(host, "hello",);
    expect(host.showErrorMessages,).toEqual([],);
  });

  it("sends the typed text with Authorization header when sessionToken is set", async () => {
    stubFetchJson(200, { id: "msg-1", assistantMessage: { id: "msg-2", content: "hi back", }, },);
    const host = makeHost({ sessionToken: "tok-abc", },);
    await handleSend(host, "hello world",);
    const captured = getCaptured();
    expect(captured.url,).toBe("http://localhost:3000/api/v1/chats/chat-1/messages",);
    expect(captured.method,).toBe("POST",);
    expect(captured.headers["authorization"],).toBe("Bearer tok-abc",);
    expect(captured.headers["content-type"],).toBe("application/json",);
    const body = JSON.parse(captured.body,) as { idempotencyKey?: string };
    expect(body,).toMatchObject({ content: "hello world", role: "user", },);
    expect(body.idempotencyKey,).toBeString();
    expect(captured.headers["idempotency-key"],).toBe(body.idempotencyKey,);
    expect(host.addedMessages,).toEqual([
      { id: "msg-1", role: "user", content: "hello world", },
      { id: "msg-2", role: "assistant", content: "hi back", },
    ],);

    expect(host.isSending,).toBe(false,);
  });

  it("omits Authorization when sessionToken is undefined", async () => {
    stubFetchJsonSequence(200, [
      { id: "msg-1", },
      { data: [{ id: "msg-1", role: "user", content: "hello", },], },
    ],);

    const host = makeHost({ sessionToken: undefined, },);
    await handleSend(host, "hello",);
    const captured = getCaptured();
    expect(captured.headers["authorization"],).toBeUndefined();
    expect(host.addedMessages,).toEqual([{ id: "msg-1", role: "user", content: "hello", },],);
  });

  it("sends Accept-Language for a concrete LOOP_LORE_LOCALE so command replies localize", async () => {
    await withLocale("de", async () => {
      stubFetchJson(200, { id: "msg-1", assistantMessage: { id: "msg-2", content: "**Aelar — Stats**", }, },);
      const host = makeHost({ sessionToken: undefined, },);
      await handleSend(host, "/stats",);
      expect(getCaptured().headers["accept-language"],).toBe("de",);
    },);
  });

  it("sends no Accept-Language when LOOP_LORE_LOCALE is unset", async () => {
    await withLocale(undefined, async () => {
      stubFetchJson(200, { id: "msg-1", assistantMessage: { id: "msg-2", content: "**Aelar — Stats**", }, },);
      const host = makeHost({ sessionToken: undefined, },);
      await handleSend(host, "/stats",);
      expect(getCaptured().headers["accept-language"],).toBeUndefined();
    },);
  });

  it("adds only the user message when the response has no assistantMessage", async () => {
    stubFetchJsonSequence(200, [
      { id: "msg-1", },
      { data: [{ id: "msg-1", role: "user", content: "hi", },], },
    ],);

    const host = makeHost({ sessionToken: "tok", },);
    await handleSend(host, "hi",);
    expect(host.addedMessages,).toEqual([{ id: "msg-1", role: "user", content: "hi", },],);
  });

  it("refreshes the transcript when the LLM path omits assistantMessage", async () => {
    stubFetchJsonSequence(200, [
      { id: "msg-1", },
      {
        data: [
          { id: "msg-1", role: "user", content: "hi", },
          { id: "msg-2", role: "assistant", content: "streamed reply", },
        ],
      },
    ],);

    const host = makeHost({ sessionToken: "tok", },);
    await handleSend(host, "hi",);
    expect(host.rendered,).toHaveLength(1,);
    expect(host.rendered[0]!.map((m,) => m.content),).toEqual(["hi", "streamed reply",],);
  });

  it("routes a 4xx response to showError and resets isSending", async () => {
    stubFetchJson(422, { error: "validation failed", },);
    const host = makeHost({ sessionToken: "tok", },);
    await handleSend(host, "hi",);
    expect(host.showErrorMessages.length,).toBe(1,);
    expect(host.showErrorMessages[0],).toContain("HTTP 422",);
    expect(host.isSending,).toBe(false,);
    expect(host.addedMessages,).toEqual([],);
  });

  it("shows a fixed VN choice label for a typed free-send 409 without echoing the body", async () => {
    const secret = "hidden prompt text token=abc123";
    stubFetchJson(409, {
      error: secret,
      code: "CONFLICT",
      data: { reason: "pending_choice", decisionId: "c2", },
    },);

    const host = makeHost({ sessionToken: "tok", },);
    await handleSend(host, "hi",);
    expect(host.showErrorMessages,).toEqual(["VN choice pending",],);
    expect(host.showErrorMessages[0],).not.toContain("CONFLICT",);
    expect(host.showErrorMessages[0],).not.toContain(secret,);
    expect(host.isSending,).toBe(false,);
  });

  it("shows a fixed VN question label for a string-body typed 409", async () => {
    setFetch(async () =>
      new Response(
        JSON.stringify({
          error: "hidden prompt token=abc123",
          code: "CONFLICT",
          data: { reason: "pending_question", },
        },),
        { status: 409, headers: { "Content-Type": "text/plain", }, },
      )
    );

    const host = makeHost();
    await handleSend(host, "hi",);
    expect(host.showErrorMessages,).toEqual(["VN question pending",],);
  });

  it("keeps the generic conflict label for a 409 without a typed VN reason", async () => {
    stubFetchJson(409, { error: "busy", code: "CONFLICT", data: { reason: "chat_paused", }, },);
    const host = makeHost();
    await handleSend(host, "hi",);
    expect(host.showErrorMessages.length,).toBe(1,);
    expect(host.showErrorMessages[0],).toContain("HTTP 409",);
    expect(host.showErrorMessages[0],).toContain("CONFLICT",);
  });

  it("routes a network throw to showError and resets isSending", async () => {
    setFetch(async () => {
      throw new Error("ECONNREFUSED",);
    },);

    const host = makeHost({ sessionToken: "tok", },);
    await handleSend(host, "hi",);
    expect(host.showErrorMessages,).toEqual(["ECONNREFUSED",],);
    expect(host.isSending,).toBe(false,);
  });

  it("drops a send whose chat was switched while the POST was in flight", async () => {
    const gate = Promise.withResolvers<Response>();
    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      recordRequest(url, init,);
      if (String(url,).includes(AGE_GATE_STATUS_URL,)) { return ageGateStatusResponse(); }
      return gate.promise;
    },);

    const host = makeHost({ sessionToken: "tok", },);
    const pending = handleSend(host, "old turn",);

    // Let the POST start, then switch chats the way F1 does mid-generation.
    await new Promise((resolve,) => setImmediate(resolve,));
    host.chatId = "chat-2";
    gate.resolve(
      new Response(
        JSON.stringify({
          id: "msg-old",
          assistantMessage: { id: "reply-old", content: "old chat reply", },
        },),
        {
          status: 200,
          headers: { "Content-Type": "application/json", },
        },
      ),
    );

    await pending;

    // Assert on the send's own request, not the most recent capture: sibling
    // files can leak a late admin health probe into the shared fetch stub.
    const send = allCaptured().find((c,) => c.url.includes("/chats/chat-1/messages",));
    expect(send,).toBeDefined();
    expect(host.addedMessages,).toEqual([],);
    expect(host.rendered,).toEqual([],);
    expect(host.showErrorMessages,).toEqual([],);
  });

  it("registers an active send whose abort aborts the blocking POST", async () => {
    const gate = Promise.withResolvers<Response>();
    let signal: AbortSignal | undefined;
    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      recordRequest(url, init,);
      if (String(url,).includes(AGE_GATE_STATUS_URL,)) { return ageGateStatusResponse(); }
      signal = init?.signal ?? undefined;
      return gate.promise;
    },);

    const activeRef: { current: ActiveSend | null } = { current: null, };
    const host = makeHost({
      setActiveSend: (send,) => {
        activeRef.current = send;
      },
    },);

    const pending = handleSend(host, "long turn",);
    await new Promise((resolve,) => setImmediate(resolve,));

    expect(activeRef.current?.chatId,).toBe("chat-1",);
    expect(signal?.aborted,).toBe(false,);
    activeRef.current!.abort();
    gate.reject(new Error("aborted",),);
    await pending;

    expect(signal?.aborted,).toBe(true,);
    expect(host.isSending,).toBe(false,);
    expect(host.showErrorMessages,).toEqual([],);
    expect(host.addedMessages,).toEqual([],);
  });

  it("remembers a terminal battle and reloads the transcript", async () => {
    const summaryText = "**Combat over - the party win!**\nRounds: 3 - Combatants: 2 - Survivors: 1";
    const actionPayload = {
      battleId: "battle-1",
      battle: { id: "battle-1", status: "completed", round: 3, log: [], },
      summary: {
        battleId: "battle-1",
        over: true,
        winner: "player",
        rounds: 3,
        survivors: ["Hero",],
        fallen: [],
        lines: ["**Combat over - the party win!**", "Rounds: 3 - Combatants: 2 - Survivors: 1",],
      },
    };

    stubFetchJsonSequence(200, [
      { command: "attack", systemMessage: summaryText, action: "battle-updated", actionPayload, },
      { data: [{ id: "m-1", role: "system", content: summaryText, },], },
    ],);

    const remembered: { payload: unknown; text: string }[] = [];
    const host = makeHost({
      rememberBattlePayload: (payload, text,) => {
        remembered.push({ payload, text, },);
      },
    },);

    await handleSend(host, "/attack Ogre",);

    expect(remembered,).toHaveLength(1,);
    expect(remembered[0]!.text,).toBe(summaryText,);
    expect(host.rendered,).toHaveLength(1,);
    expect(host.addedMessages.map((message,) => message.role),).toEqual(["system",],);
    expect((host.addedMessages[0] as { id?: string }).id,).toBeString();
  });

  it("does not remember a command payload without a terminal summary", async () => {
    stubFetchJson(200, {
      command: "battle",
      systemMessage: "**Battle started!**",
      action: "battle-started",
      actionPayload: { battle: { id: "battle-1", status: "active", round: 1, log: [], }, },
    },);

    const remembered: unknown[] = [];
    const host = makeHost({
      rememberBattlePayload: (payload,) => {
        remembered.push(payload,);
      },
    },);

    await handleSend(host, "/battle start",);

    expect(remembered,).toEqual([],);
    expect(host.addedMessages.map((message,) => message.content),).toEqual(["**Battle started!**",],);
  });

  it("drops a battle payload that arrives after the chat switched", async () => {
    const gate = Promise.withResolvers<Response>();
    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      recordRequest(url, init,);
      if (String(url,).includes(AGE_GATE_STATUS_URL,)) { return ageGateStatusResponse(); }
      return gate.promise;
    },);

    const remembered: unknown[] = [];
    const host = makeHost({
      rememberBattlePayload: (payload,) => {
        remembered.push(payload,);
      },
    },);

    const pending = handleSend(host, "/attack Ogre",);
    await new Promise((resolve,) => setImmediate(resolve,));
    host.chatId = "chat-2";
    gate.resolve(
      new Response(
        JSON.stringify({
          command: "attack",
          systemMessage: "**Combat over - the party win!**",
          actionPayload: {
            battleId: "battle-1",
            summary: {
              battleId: "battle-1",
              over: true,
              winner: "player",
              rounds: 3,
              survivors: [],
              fallen: [],
              lines: ["**Combat over - the party win!**",],
            },
          },
        },),
        { status: 200, headers: { "Content-Type": "application/json", }, },
      ),
    );

    await pending;

    expect(remembered,).toEqual([],);
    expect(host.rendered,).toEqual([],);
  });

  it("shows the age-consent hint and skips the POST when the gate is enabled and unpassed", async () => {
    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      recordRequest(url, init,);
      if (String(url,).includes(AGE_GATE_STATUS_URL,)) {
        return new Response(JSON.stringify({ isEnabled: true, hasPassed: false, },), {
          status: 200,
          headers: { "Content-Type": "application/json", },
        },);
      }

      throw new Error("POST must not be sent",);
    },);

    const host = makeHost({ sessionToken: "tok-gated", },);
    await handleSend(host, "hello",);

    expect(host.showErrorMessages,).toEqual(["To use this service, you must confirm you are old enough.",],);
    expect(allCaptured().some((c,) => c.url.includes("/chats/chat-1/messages",)),).toBe(false,);
    expect(host.isSending,).toBe(false,);
  });

  it("fails open and POSTs when the age-gate status request throws", async () => {
    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      recordRequest(url, init,);
      if (String(url,).includes(AGE_GATE_STATUS_URL,)) {
        throw new Error("status unavailable",);
      }

      return new Response(
        JSON.stringify({ id: "msg-1", assistantMessage: { id: "msg-2", content: "hi back", }, },),
        { status: 200, headers: { "Content-Type": "application/json", }, },
      );
    },);

    const host = makeHost({ sessionToken: "tok-failopen", },);
    await handleSend(host, "hello",);

    expect(host.showErrorMessages,).toEqual([],);
    expect(host.addedMessages,).toEqual([
      { id: "msg-1", role: "user", content: "hello", },
      { id: "msg-2", role: "assistant", content: "hi back", },
    ],);

    expect(allCaptured().some((c,) => c.url.includes("/chats/chat-1/messages",)),).toBe(true,);
  });
});

describe("loadMessages", () => {
  it("returns early without calling fetch when no chatId is set", async () => {
    setFetch(fetchMustNotBeCalled(),);
    const host = makeHost({ chatId: null, },);
    await loadMessages(host,);
    expect(host.rendered,).toEqual([],);
  });

  it("asks for page 1 at the page size it renders, with the bearer token", async () => {
    stubFetchJson(200, {
      data: [{ id: "m1", role: "user", content: "hi", }, { id: "m2", role: "assistant", content: "yo", },],
      pagination: { total: 2, page: 1, pageSize: 200, totalPages: 1, },
    },);

    const host = makeHost({ sessionToken: "tok", },);
    await loadMessages(host,);

    const captured = getCaptured();
    expect(captured.url,).toBe("http://localhost:3000/api/v1/chats/chat-1/messages?page=1&pageSize=200",);
    expect(captured.method,).toBe("GET",);
    expect(captured.headers["authorization"],).toBe("Bearer tok",);
    // One request for a chat that fits the page, and its rows reach the list.
    expect(allCaptured(),).toHaveLength(1,);
    expect(host.rendered,).toEqual([[
      { id: "m1", role: "user", content: "hi", },
      { id: "m2", role: "assistant", content: "yo", },
    ],],);
  });

  // The defect this pins: the endpoint pages by page/pageSize and its envelope
  // carries the metadata under `pagination`, so a read of page 1 alone showed the
  // OPENING turns of a long chat forever. The TUI now reads the last page.
  it("re-reads the last page when the chat is longer than one page", async () => {
    const firstPage = {
      data: [{ id: "m1", role: "user", content: "oldest", },],
      pagination: { total: 250, page: 1, pageSize: 200, totalPages: 2, },
    };

    const lastPage = {
      data: [{ id: "m49", role: "user", content: "newest", }, { id: "m50", role: "assistant", content: "reply", },],
      pagination: { total: 250, page: 2, pageSize: 200, totalPages: 2, },
    };

    stubFetchJsonSequence(200, [firstPage, lastPage,],);

    const host = makeHost();
    await loadMessages(host,);

    expect(allCaptured().map((c,) => c.url),).toEqual([
      "http://localhost:3000/api/v1/chats/chat-1/messages?page=1&pageSize=200",
      "http://localhost:3000/api/v1/chats/chat-1/messages?page=2&pageSize=200",
    ],);

    // Only the tail is rendered — and exactly once, never prepended to.
    expect(host.rendered,).toHaveLength(1,);
    expect(host.rendered[0]!.map((m,) => m.content),).toEqual(["newest", "reply",],);
  });

  // A chat switch clears the list (chat/index.ts) and starts the new chat's own
  // load; a page still in flight for the previous chat must not repopulate it.
  it("drops a page that lands after the chat switched", async () => {
    let release: () => void = () => {};
    const landed = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      recordRequest(url, init,);
      await landed;
      return new Response(
        JSON.stringify({
          data: [{ id: "old-1", role: "user", content: "previous chat", },],
          pagination: { total: 1, page: 1, pageSize: 200, totalPages: 1, },
        },),
        { status: 200, headers: { "Content-Type": "application/json", }, },
      );
    },);

    const host = makeHost({ chatId: "chat-old", },);
    const load = loadMessages(host,);
    host.chatId = "chat-new";
    release();
    await load;

    expect(host.rendered,).toEqual([],);
    expect(host.showErrorMessages,).toEqual([],);
  });

  it("drops the last page when the chat switched between the two reads", async () => {
    let releaseLast: () => void = () => {};
    const lastInFlight = new Promise<void>((resolve,) => {
      releaseLast = resolve;
    },);

    let secondRequestedResolve: () => void = () => {};
    const secondRequested = new Promise<void>((resolve,) => {
      secondRequestedResolve = resolve;
    },);

    let call = 0;
    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      recordRequest(url, init,);
      call++;
      if (call === 1) {
        return new Response(
          JSON.stringify({ data: [], pagination: { total: 250, page: 1, pageSize: 200, totalPages: 2, }, },),
          { status: 200, headers: { "Content-Type": "application/json", }, },
        );
      }

      secondRequestedResolve();
      await lastInFlight;
      return new Response(
        JSON.stringify({
          data: [{ id: "old-50", role: "assistant", content: "previous chat tail", },],
          pagination: { total: 250, page: 2, pageSize: 200, totalPages: 2, },
        },),
        { status: 200, headers: { "Content-Type": "application/json", }, },
      );
    },);

    const host = makeHost({ chatId: "chat-old", },);
    const load = loadMessages(host,);
    // The last page is in flight for `chat-old`; switch before it lands.
    await secondRequested;
    host.chatId = "chat-new";
    releaseLast();
    await load;

    expect(host.rendered,).toEqual([],);
    expect(host.showErrorMessages,).toEqual([],);
  });

  it("renders an empty list when the chat has no messages", async () => {
    stubFetchJson(200, {
      data: [],
      pagination: { total: 0, page: 1, pageSize: 200, totalPages: 0, },
    },);

    const host = makeHost();
    await loadMessages(host,);

    expect(host.rendered,).toEqual([[],],);
    expect(allCaptured(),).toHaveLength(1,);
  });

  it("reports the failure and renders nothing when the last page read fails", async () => {
    let call = 0;
    setFetch(async () => {
      call++;
      const ok = call === 1;
      return new Response(
        JSON.stringify(
          ok
            ? { data: [], pagination: { total: 900, page: 1, pageSize: 200, totalPages: 5, }, }
            : { error: "boom", },
        ),
        {
          status: ok ? 200 : 500,
          headers: { "Content-Type": "application/json", },
        },
      );
    },);

    const host = makeHost();
    await loadMessages(host,);

    expect(host.showErrorMessages,).toEqual(["Failed to load messages (HTTP 500)",],);
    expect(host.rendered,).toEqual([],);
  });

  it("routes a 4xx response to showError with status-aware message", async () => {
    stubFetchJson(401, { error: "unauthorized", },);
    const host = makeHost();
    await loadMessages(host,);
    expect(host.showErrorMessages,).toEqual(["Failed to load messages (HTTP 401)",],);
    expect(host.rendered,).toEqual([],);
  });

  it("routes a network throw to showError", async () => {
    setFetch(async () => {
      throw new Error("netfail",);
    },);

    const host = makeHost();
    await loadMessages(host,);
    expect(host.showErrorMessages,).toEqual(["Network error loading messages: netfail",],);
  });

  // --- URL encoding tests ---

  it("percent-encodes chatId containing / in handleSend", async () => {
    const host = makeHost({ chatId: "abc/def", },);
    stubFetchJson(201, { id: "m1", },);
    await handleSend(host, "hello",);
    const captured = getCaptured();
    expect(captured.url,).toContain("abc%2Fdef",);
    expect(captured.url,).not.toContain("abc/def",);
  });

  it("percent-encodes chatId containing ? in handleSend", async () => {
    const host = makeHost({ chatId: "abc?def", },);
    stubFetchJson(201, { id: "m1", },);
    await handleSend(host, "hello",);
    const captured = getCaptured();
    expect(captured.url,).toContain("abc%3Fdef",);
  });

  it("percent-encodes chatId in loadMessages", async () => {
    const host = makeHost({ chatId: "abc/def", },);
    stubFetchJson(200, { data: [], pagination: { total: 0, page: 1, pageSize: 200, totalPages: 0, }, },);
    await loadMessages(host,);
    const captured = getCaptured();
    expect(captured.url,).toContain("abc%2Fdef",);
  });
});

describe("loadEarlierMessages", () => {
  it("does nothing without a paging cursor or an earlier page", async () => {
    setFetch(fetchMustNotBeCalled(),);
    await loadEarlierMessages(makeHost(),);
    await loadEarlierMessages(makeHost({ paging: { page: 1, totalPages: 3, }, },),);
    expect(allCaptured(),).toEqual([],);
  });

  // The defect this pins: the widget rendered the newest page only, so the
  // rest of a long chat was unreachable. Scrolling up fetches page-1 and
  // prepends it instead of replacing the window.
  it("fetches the page above the loaded window and prepends it", async () => {
    stubFetchJson(200, {
      data: [{ id: "m1", role: "user", content: "older", }, { id: "m2", role: "assistant", content: "older reply", },],
      pagination: { total: 250, page: 1, pageSize: 200, totalPages: 2, },
    },);

    const host = makeHost({ paging: { page: 2, totalPages: 2, }, },);
    await loadEarlierMessages(host,);

    expect(getCaptured().url,).toBe("http://localhost:3000/api/v1/chats/chat-1/messages?page=1&pageSize=200",);
    expect(host.prepended,).toEqual([[
      { id: "m1", role: "user", content: "older", },
      { id: "m2", role: "assistant", content: "older reply", },
    ],],);

    // The tail stays untouched: only prepend runs, never a setMessages swap.
    expect(host.rendered,).toEqual([],);
    expect(host.paging,).toEqual({ page: 1, totalPages: 2, },);
  });

  it("moves the cursor before the request so a second scroll-up is a no-op", async () => {
    let release: () => void = () => {};
    const landed = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      recordRequest(url, init,);
      await landed;
      return new Response(
        JSON.stringify({ data: [], pagination: { total: 250, page: 1, pageSize: 200, totalPages: 2, }, },),
        { status: 200, headers: { "Content-Type": "application/json", }, },
      );
    },);

    const host = makeHost({ paging: { page: 2, totalPages: 2, }, },);
    const first = loadEarlierMessages(host,);
    await loadEarlierMessages(host,);
    release();
    await first;

    expect(allCaptured(),).toHaveLength(1,);
  });

  it("keeps the window and restores the cursor when the read fails", async () => {
    stubFetchJson(500, { error: "boom", },);
    const host = makeHost({ paging: { page: 2, totalPages: 2, }, },);
    await loadEarlierMessages(host,);

    expect(host.prepended,).toEqual([],);
    expect(host.paging,).toEqual({ page: 2, totalPages: 2, },);
    expect(host.showErrorMessages,).toEqual(["Failed to load messages (HTTP 500)",],);
  });
});

describe("API base resolution", () => {
  it("uses an env base set after module import", async () => {
    const key = "LOOP_LORE_API_BASE_URL";
    const original = process.env[key];
    process.env[key] = "http://late.test";
    try {
      stubFetchJson(200, { data: [], },);
      const result = await loadCommands(undefined, null,);
      expect(result.ok,).toBe(true,);
      expect(getCaptured().url,).toContain("http://late.test/",);
    } finally {
      if (original === undefined) { delete process.env[key]; }
      else { process.env[key] = original; }
    }
  });
});

describe("cancelGeneration", () => {
  it("posts the chat id and bearer token", async () => {
    stubFetchJson(200, {},);
    await cancelGeneration("chat-1", "tok",);

    const captured = getCaptured();
    expect(captured.url,).toContain("/api/v1/generation/cancel",);
    expect(captured.method,).toBe("POST",);
    expect(captured.headers["authorization"],).toBe("Bearer tok",);
    expect(JSON.parse(captured.body,),).toEqual({ chatId: "chat-1", },);
  });

  it("swallows transport failures so the caller can leave the turn", async () => {
    setFetch(async () => {
      throw new Error("offline",);
    },);

    await expect(cancelGeneration("chat-1",),).resolves.toBeUndefined();
  });
});

describe("fetchJson", () => {
  it("routes through the fetch seam and returns the parsed envelope", async () => {
    const requested: string[] = [];
    setFetch(async (url: string | URL | Request,) => {
      requested.push(String(url,),);
      return new Response(JSON.stringify({ data: [1, 2,], },), {
        status: 200,
        headers: { "Content-Type": "application/json", },
      },);
    },);

    const result = await fetchJson<{ data: number[] }>("http://localhost/api/v1/commands",);

    expect(requested,).toEqual(["http://localhost/api/v1/commands",],);
    expect(result.ok,).toBe(true,);
    if (result.ok) { expect(result.data,).toEqual({ data: [1, 2,], },); }
  });
});

describe("uploadVoiceNote", () => {
  const fixture = join(
    import.meta.dir,
    `../../.tmp/voice-note-fixture-${process.pid}.wav`,
  );

  /** Write the audio fixture, run `body`, always remove it. */
  async function withFixture(body: () => Promise<void>,): Promise<void> {
    await Bun.write(fixture, "RIFFpayload",);
    try {
      await body();
    } finally {
      rmSync(fixture, { force: true, },);
    }
  }

  it("posts multipart with an explicit audio mime and returns the asset id", async () => {
    let seenUrl = "";
    const seen: { file: File | null } = { file: null, };
    setFetch(async (url: string | URL | Request, init?: RequestInit,) => {
      seenUrl = String(url,);
      if (init?.body instanceof FormData) {
        const file = init.body.get("file",);
        seen.file = file instanceof File ? file : null;
      }

      return new Response(JSON.stringify({ id: "vn-1", },), {
        status: 200,
        headers: { "Content-Type": "application/json", },
      },);
    },);

    await withFixture(async () => {
      const result = await uploadVoiceNote(makeHost({ sessionToken: "tok", },), fixture,);
      expect(result,).toEqual({ ok: true, assetId: "vn-1", },);
    },);

    expect(seenUrl,).toContain("/api/v1/chats/chat-1/voice-notes",);
    // The backend 422s an empty mime; the File must carry an explicit audio type.
    expect(seen.file?.type.startsWith("audio/",),).toBe(true,);
    expect(seen.file?.name,).toContain(".wav",);
  });

  it("refuses an empty path without fetching", async () => {
    setFetch(fetchMustNotBeCalled(),);
    const result = await uploadVoiceNote(makeHost(), "  ",);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("Usage: /voice-note",); }
  });

  it("surfaces a backend 422 as an error row", async () => {
    setFetch(async () =>
      new Response(JSON.stringify({ message: "Unsupported voice-note type", },), {
        status: 422,
        headers: { "Content-Type": "application/json", },
      },)
    );

    await withFixture(async () => {
      await expect(uploadVoiceNote(makeHost(), fixture,),).resolves.toEqual({
        ok: false,
        error: "Voice-note upload failed (HTTP 422)",
      },);
    },);
  });
});
