// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the TUI command-action dispatch: media commands answer POST
 * /messages with an action payload instead of a chat row, so the TUI posts
 * the generation call itself. Web-only actions surface an explicit status line.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, } from "./api";
import { dispatchCommandAction, handleCommandResponse, } from "./command-actions";
import * as groupCommands from "./group-commands";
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
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    return Promise.resolve({
      ok: true,
      data: data as T,
      status: 200,
      headers: new Headers(),
    },);
  };

  setFetch(fn,);
  groupCommands.setFetch(fn,);
}

afterEach(() => {
  calls.length = 0;
  setFetch(realFetch,);
  groupCommands.setFetch(realFetch,);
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
    const shown: string[] = [];
    const host = makeHost({ addMessage: (message: ChatMessage,) => shown.push(message.content,), },);

    await dispatchCommandAction(makeHost({ chatId: "", },), {
      action: "generate-voice",
      actionPayload: { text: "x", },
    },);

    await dispatchCommandAction(host, {
      action: "generate-unknown",
      actionPayload: { prompt: "x", },
    },);

    expect(calls.length,).toBe(0,);
    expect(shown,).toEqual([`Action "generate-unknown" (x) is not available in the TUI. Use the web UI.`,],);
  });

  it("runs generate-caption against the caption endpoint", async () => {
    stubClient({ data: { captions: [], }, },);
    await dispatchCommandAction(makeHost(), {
      action: "generate-caption",
      actionPayload: { assetIds: ["a1", "a2",], },
    },);

    expect(calls[0]!.url,).toEndWith("/api/v1/generation/caption",);
    expect(calls[0]!.options.body,).toMatchObject({ chatId: "chat-1", assetIds: ["a1", "a2",], },);
  });

  it("dispatches link-music and link-asset to their existing routes", async () => {
    stubClient({ data: { ok: true, }, },);
    await dispatchCommandAction(makeHost(), {
      action: "link-music",
      actionPayload: { url: "https://example.com/track", },
    },);

    await dispatchCommandAction(makeHost(), {
      action: "link-asset",
      actionPayload: { assetId: "a1", entityType: "chat", entityId: "chat-1", },
    },);

    expect(calls[0]!.url,).toEndWith("/api/v1/chats/chat-1/music-links",);
    expect(calls[0]!.options.body,).toEqual({ url: "https://example.com/track", },);
    expect(calls[1]!.url,).toEndWith("/api/v1/assets/a1/links",);
    expect(calls[1]!.options.body,).toEqual({ entityType: "chat", entityId: "chat-1", },);
  });

  it("creates a quest for the chat's world", async () => {
    let response: unknown = { world_id: "world-1", };
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (url.endsWith("/chats/chat-1",)) { response = { world_id: "world-1", }; }
      else { response = { data: { id: "quest-1", }, }; }

      return Promise.resolve({ ok: true, data: response as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    groupCommands.setFetch(fn,);

    const shown: string[] = [];
    await dispatchCommandAction(makeHost({ addMessage: (m: ChatMessage,) => shown.push(m.content,), },), {
      action: "create-quest",
      actionPayload: { description: "Find the relic", },
    },);

    expect(calls.map((call,) => call.url),).toEqual([
      expect.stringContaining("/api/v1/chats/chat-1",),
      expect.stringContaining("/api/v1/worlds/world-1/quests",),
    ],);

    expect(calls[1]!.options.body,).toEqual({ chatId: "chat-1", description: "Find the relic", },);
    expect(shown,).toEqual(["Quest created: Find the relic",],);
  });

  it("reuses the group-chat impersonation wrapper", async () => {
    stubClient({ ok: true, },);
    const shown: string[] = [];
    await dispatchCommandAction(makeHost({ addMessage: (m: ChatMessage,) => shown.push(m.content,), },), {
      action: "impersonate-toggle",
      actionPayload: { actorId: "actor-7", },
    },);

    expect(calls[0]!.url,).toEndWith("/api/v1/chats/chat-1/impersonate",);
    expect(calls[0]!.options.method,).toBe("PUT",);
    expect(calls[0]!.options.body,).toEqual({ impersonateActorId: "actor-7", },);
    expect(shown,).toEqual(["Impersonating actor-7.",],);
  });

  it("reports a web-only action explicitly instead of dropping it", async () => {
    stubClient({ ok: true, },);
    const shown: string[] = [];
    await dispatchCommandAction(makeHost({ addMessage: (m: ChatMessage,) => shown.push(m.content,), },), {
      action: "wizard-confirm",
      actionPayload: {},
    },);

    expect(calls.length,).toBe(0,);
    expect(shown[0],).toContain(`Action "wizard-confirm"`,);
    expect(shown[0],).toContain("Use the web UI.",);
  });
});
