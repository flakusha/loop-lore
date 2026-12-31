// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI `/pending` subcommands and their request shapes. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setToolsFetch, } from "./message-tools-commands";
import {
  dispatchPendingCommand,
  MAX_ANSWER_LENGTH,
  parsePendingCommand,
  refreshPendingHint,
} from "./pending-message";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Respond to every call with one shared payload. */
function stub(data: unknown,): void {
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
  };

  setToolsFetch(fn,);
}

/** Respond with a non-ok status. */
function stubError(status_: number,): void {
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    return Promise.resolve(
      { ok: false, status: status_, headers: new Headers(), error: new Error("HTTP " + status_,), },
    );
  };

  setToolsFetch(fn,);
}

/** Minimal host capturing transcript lines and errors. */
function makeHost(chatId: string | null = "chat-1",): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  return {
    requestRender: noop,
    chatId,
    messages: [],
    isSending: false,
    sessionToken: "tok",
    sendTimeoutMs: 300_000,
    addMessage: (message: ChatMessage,) => shown.push(message.content,),
    setMessages: noop,
    scrollToBottom: noop,
    showTyping: noop,
    hideTyping: noop,
    showError: (message: string,) => errors.push(message,),
    shown,
    errors,
  };
}

afterEach(() => {
  calls.length = 0;
  setToolsFetch(safeFetch,);
},);

describe("parsePendingCommand", () => {
  it("returns null for non-pending input", () => {
    expect(parsePendingCommand("/chars",),).toBeNull();
    expect(parsePendingCommand("/pendingish",),).toBeNull();
    expect(parsePendingCommand("hello",),).toBeNull();
  });

  it("parses the bare listing", () => {
    expect(parsePendingCommand("/pending",),).toEqual({ kind: "show", },);
    expect(parsePendingCommand("/pending   ",),).toEqual({ kind: "show", },);
  });

  it("parses answer and the edit alias with multi-word text", () => {
    expect(parsePendingCommand("/pending answer open the door",),).toEqual(
      { kind: "answer", answer: "open the door", },
    );

    expect(parsePendingCommand("/pending edit  try  again ",),).toEqual(
      { kind: "answer", answer: "try again", },
    );
  });

  it("parses remove and help", () => {
    expect(parsePendingCommand("/pending remove",),).toEqual({ kind: "remove", },);
    expect(parsePendingCommand("/pending help",),).toEqual({ kind: "help", },);
  });

  it("flags unknown subcommands", () => {
    expect(parsePendingCommand("/pending bogus",),).toEqual({ kind: "unknown", token: "bogus", },);
  });
});

describe("dispatchPendingCommand", () => {
  it("leaves the bare listing and foreign commands to the other dispatchers", async () => {
    expect(await dispatchPendingCommand(makeHost(), "/pending",),).toBe(false,);
    expect(await dispatchPendingCommand(makeHost(), "/chars",),).toBe(false,);
    expect(calls,).toEqual([],);
  });

  it("answers with POST and the { answer } body", async () => {
    stub({ ok: true, },);
    const host = makeHost();
    expect(await dispatchPendingCommand(host, "/pending answer hold on",),).toBe(true,);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.url,).toBe("http://localhost:3000/api/v1/chats/chat-1/pending-message/answer",);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ answer: "hold on", },);
    expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);
    expect(host.shown,).toEqual(["Pending question answered.",],);
  });

  it("routes the edit alias through the same answer payload", async () => {
    stub({ ok: true, },);
    await dispatchPendingCommand(makeHost(), "/pending edit do it",);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ answer: "do it", },);
  });

  it("rejects an empty answer before any request", async () => {
    const host = makeHost();
    expect(await dispatchPendingCommand(host, "/pending answer   ",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage",);
    expect(calls,).toEqual([],);
  });

  it("rejects answers over the server bound before any request", async () => {
    const host = makeHost();
    const long = "x".repeat(MAX_ANSWER_LENGTH + 1,);
    expect(await dispatchPendingCommand(host, `/pending answer ${long}`,),).toBe(true,);
    expect(host.errors[0],).toContain("too long",);
    expect(calls,).toEqual([],);
  });

  it("removes with DELETE and reports the dismissal", async () => {
    stub({ chatId: "chat-1", pending: null, },);
    const host = makeHost();
    expect(await dispatchPendingCommand(host, "/pending remove",),).toBe(true,);
    expect(calls[0]?.url,).toBe("http://localhost:3000/api/v1/chats/chat-1/pending-message",);
    expect(calls[0]?.options.method,).toBe("DELETE",);
    expect(host.shown,).toEqual(["Pending question dismissed.",],);
  });

  it("surfaces transport errors", async () => {
    stubError(409,);
    const host = makeHost();
    expect(await dispatchPendingCommand(host, "/pending remove",),).toBe(true,);
    expect(host.errors[0],).toBe("Dismiss failed: HTTP 409",);
    expect(host.shown,).toEqual([],);
  });

  it("shows usage for unknown subcommands without a request", async () => {
    const host = makeHost();
    expect(await dispatchPendingCommand(host, "/pending nope",),).toBe(true,);
    expect(host.errors[0],).toContain('Unknown /pending subcommand "nope"',);
    expect(calls,).toEqual([],);
  });

  it("reports a missing chat without a request", async () => {
    const host = makeHost(null,);
    expect(await dispatchPendingCommand(host, "/pending remove",),).toBe(true,);
    expect(host.errors[0],).toContain("No active chat",);
    expect(calls,).toEqual([],);
  });

  it("prints help without a request", async () => {
    const host = makeHost();
    expect(await dispatchPendingCommand(host, "/pending help",),).toBe(true,);
    expect(host.shown[0],).toContain("/pending remove",);
    expect(calls,).toEqual([],);
  });
});

describe("refreshPendingHint", () => {
  it("GETs the pending state and prints the hint when a question is parked", async () => {
    stub({ chatId: "chat-1", pending: { askId: "a-1", question: "Proceed?", createdAt: "t", }, },);
    const host = makeHost();
    await refreshPendingHint(host, "chat-1",);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.url,).toBe("http://localhost:3000/api/v1/chats/chat-1/pending-message",);
    expect(calls[0]?.options.method,).toBe("GET",);
    expect(host.shown[0],).toContain("Pending question: Proceed?",);
    expect(host.shown[0],).toContain("/pending answer <text> or /pending remove",);
    expect(host.errors,).toEqual([],);
  });

  it("stays quiet for a chat without a parked question", async () => {
    stub({ chatId: "chat-1", pending: null, },);
    const host = makeHost();
    await refreshPendingHint(host, "chat-1",);
    expect(host.shown,).toEqual([],);
    expect(host.errors,).toEqual([],);
  });

  it("reports HTTP failures", async () => {
    stubError(500,);
    const host = makeHost();
    await refreshPendingHint(host, "chat-1",);
    expect(host.errors[0],).toContain("Pending message check failed",);
  });

  it("stays silent on a transport failure so the chat opens cleanly offline", async () => {
    setToolsFetch(<T,>(_url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
      Promise.resolve(
        { ok: false, error: new Error("getaddrinfo EAI_AGAIN",), headers: new Headers(), },
      )
    );

    const host = makeHost();
    await refreshPendingHint(host, "chat-1",);
    expect(host.errors,).toEqual([],);
    expect(host.shown,).toEqual([],);
  });
});
