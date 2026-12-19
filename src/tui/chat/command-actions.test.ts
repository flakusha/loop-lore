// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the TUI command-action dispatch: media commands answer POST
 * /messages with an action payload instead of a chat row, so the TUI posts
 * the generation call itself.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, } from "./api";
import { dispatchCommandAction, handleCommandResponse, } from "./command-actions";
import type { ChatHost, ChatMessage, } from "./types";

/** Real client restored after each test. */
const realFetch = safeFetch;

/** Calls recorded by the stub during a test, in order. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Minimal ChatHost — the dispatcher only reads plain-data fields. */
function makeHost(overrides: Partial<ChatHost> = {},): ChatHost {
  const noop = (): void => {};
  return {
    requestRender: noop,
    chatId: "chat-1",
    messages: [] as ChatMessage[],
    isSending: false,
    sessionToken: undefined,
    sendTimeoutMs: 300_000,
    addMessage: noop,
    setMessages: noop,
    scrollToBottom: noop,
    showTyping: noop,
    hideTyping: noop,
    showError: noop,
    ...overrides,
  };
}

/** Record every call and answer with `data` as the envelope. */
function stubClient(data: unknown,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({
        ok: true,
        data: data as T,
        status: 200,
        headers: new Headers(),
      },);
    },
  );
}

afterEach(() => {
  calls.length = 0;
  setFetch(realFetch,);
},);

describe("handleCommandResponse", () => {
  it("returns false for a plain message response", async () => {
    expect(await handleCommandResponse(makeHost(), {},),).toBe(false,);
  });

  it("posts the generation call for a /sfx action", async () => {
    stubClient({ data: { id: "asset-1", }, },);
    const shown: string[] = [];
    const host = makeHost({ addMessage: (message: ChatMessage,) => shown.push(message.content,), },);

    const handled = await handleCommandResponse(host, {
      command: "sfx",
      action: "generate-sfx",
      actionPayload: { prompt: "thunder", seconds: 4, },
      systemMessage: "Generating sound effect",
    },);

    expect(handled,).toBe(true,);
    expect(shown,).toEqual(["Generating sound effect",],);
    expect(calls[0]!.url,).toEndWith("/api/v1/generation/audio",);
    const body = calls[0]!.options.body as Record<string, unknown>;
    expect(body,).toMatchObject({ prompt: "thunder", seconds: 4, chatId: "chat-1", },);
  });

  it("maps /voice text to a tts prompt", async () => {
    stubClient({ data: { id: "asset-2", }, },);

    await handleCommandResponse(makeHost(), {
      command: "voice",
      action: "generate-voice",
      actionPayload: { text: "hello", messageId: "msg-9", },
    },);

    const body = calls[0]!.options.body as Record<string, unknown>;
    expect(body,).toMatchObject({
      prompt: "hello",
      messageId: "msg-9",
      subtype: "tts",
      chatId: "chat-1",
    },);
  });
});

describe("dispatchCommandAction", () => {
  it("posts the generation call for a direct generate-voice action", async () => {
    stubClient({ data: { id: "asset-3", }, },);

    await dispatchCommandAction(makeHost(), { action: "generate-voice", actionPayload: { text: "direct", }, },);

    expect(calls[0]!.url,).toEndWith("/api/v1/generation/audio",);
    const body = calls[0]!.options.body as Record<string, unknown>;
    expect(body,).toMatchObject({ prompt: "direct", subtype: "tts", chatId: "chat-1", },);
  });

  it("issues no fetch without a chat or for an unknown action", async () => {
    stubClient({ data: { id: "asset-4", }, },);

    await dispatchCommandAction(makeHost({ chatId: "", },), {
      action: "generate-voice",
      actionPayload: { text: "x", },
    },);

    await dispatchCommandAction(makeHost(), { action: "generate-unknown", actionPayload: { prompt: "x", }, },);

    expect(calls.length,).toBe(0,);
  });
});
