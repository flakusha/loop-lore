// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the TUI regen/continue/retry/variant command module: pure
 * parsing/cursor helpers plus request shapes pinned against stubbed fetch.
 * Streaming is never exercised — /retry delegates to send.ts handleSend.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { type FetchResult, safeFetch, type SafeFetchOptions, } from "../../utils";
import { setFetch as setApiFetch, } from "./api";
import {
  dispatchRegenCommand,
  nextVariantIndex,
  parseRegenCommand,
  pickRetryText,
  REGEN_COMMANDS,
  resetVariantCursor,
  setFetch,
  targetMessageId,
  type VariantRow,
} from "./regen";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Response queue: each stubbed call pops the next entry (last repeats). */
let responses: Array<Record<string, unknown>> = [];

/** Respond to each call with the next queued payload (or the last one). */
function stubWith(queue: Array<Record<string, unknown>>,): void {
  responses = queue;
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    const payload = responses.length > 1 ? responses.shift()! : responses[0] ?? {};
    return Promise.resolve({
      ok: true,
      data: payload as T,
      status: 200,
      headers: new Headers(),
    },);
  };

  setFetch(fn,);
  setApiFetch(fn,);
}

/** Minimal host capturing transcript lines and errors. */
function makeHost(rows: ChatMessage[] = [],): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  return {
    requestRender: noop,
    chatId: "chat-1",
    messages: rows,
    isSending: false,
    sessionToken: undefined,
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

const VARIANTS: VariantRow[] = [
  { id: "v-0", content: "first take", swipe_index: 0, },
  { id: "v-1", content: "second take", swipe_index: 1, },
  { id: "v-2", content: "third take", swipe_index: 2, },
];

afterEach(() => {
  calls.length = 0;
  responses = [];
  resetVariantCursor();
  setFetch(safeFetch,);
  setApiFetch(safeFetch,);
},);

describe("regen command parsing and helpers", () => {
  it("parses only its own commands", () => {
    expect(parseRegenCommand("/regen m-1 try-again",),).toEqual({
      name: "regen",
      args: ["m-1", "try-again",],
    },);

    expect(parseRegenCommand("/variant next",),).toEqual({ name: "variant", args: ["next",], },);
    expect(parseRegenCommand("/continue",),).toEqual({ name: "continue", args: [], },);
    expect(parseRegenCommand("/image foo",),).toBeNull();
    expect(parseRegenCommand("hello",),).toBeNull();
  });

  it("targets the selected message, else the newest assistant row", () => {
    const rows: ChatMessage[] = [
      { id: "u-1", role: "user", content: "hi", },
      { id: "a-1", role: "assistant", content: "ho", },
    ];

    expect(targetMessageId(makeHost(rows,),),).toBe("a-1",);
    const host = makeHost(rows,);
    host.selectedMessageId = "u-1";
    expect(targetMessageId(host,),).toBe("u-1",);
    expect(targetMessageId(makeHost([],),),).toBeNull();
  });

  it("picks the newest non-empty user message for /retry", () => {
    const rows: ChatMessage[] = [
      { id: "u-1", role: "user", content: "first", },
      { id: "a-1", role: "assistant", content: "reply", },
      { id: "u-2", role: "user", content: "second", },
    ];

    expect(pickRetryText(rows,),).toBe("second",);
    expect(pickRetryText([{ id: "a-1", role: "assistant", content: "x", },],),).toBeNull();
  });

  it("wraps the variant cursor and refuses single-variant sets", () => {
    expect(nextVariantIndex("m", 3, 1,),).toBe(1,);
    expect(nextVariantIndex("m", 3, 1,),).toBe(2,);
    expect(nextVariantIndex("m", 3, -1,),).toBe(1,);
    expect(nextVariantIndex("m", 3, -1,),).toBe(0,);
    expect(nextVariantIndex("m", 3, -1,),).toBe(2,);
    expect(nextVariantIndex("solo", 1, 1,),).toBeNull();
  });

  it("advertises its client commands", () => {
    expect(REGEN_COMMANDS.map((c,) => c.name),).toEqual([
      "regen",
      "continue",
      "retry",
      "variant",
    ],);
  });
});

describe("regen command dispatch", () => {
  const rows: ChatMessage[] = [
    { id: "u-1", role: "user", content: "hello", },
    { id: "a-1", role: "assistant", content: "reply", },
  ];

  it("ignores non-regen input", async () => {
    stubWith([{},],);
    expect(await dispatchRegenCommand(makeHost(rows,), "/image x",),).toBe(false,);
    expect(calls,).toEqual([],);
  });

  it("POSTs regenerate with chatId + default messageId and refreshes", async () => {
    stubWith([{ ready: true, cancelled: false, }, { data: [], pagination: {}, },],);
    const host = makeHost(rows,);
    expect(await dispatchRegenCommand(host, "/regen",),).toBe(true,);

    expect(calls[0]!.url,).toBe("http://localhost:3000/api/v1/generation/regenerate",);
    expect(calls[0]!.options.method,).toBe("POST",);
    expect(calls[0]!.options.body,).toEqual({ chatId: "chat-1", messageId: "a-1", },);
    expect(host.shown.join(" ",),).toContain("queued a fresh variant",);
  });

  it("forwards an explicit messageId and style to /regen", async () => {
    stubWith([{ ok: true, }, { data: [], pagination: {}, },],);
    await dispatchRegenCommand(makeHost(rows,), "/regen m-9 more-concise",);
    expect(calls[0]!.options.body,).toEqual({
      chatId: "chat-1",
      messageId: "m-9",
      style: "more-concise",
    },);
  });

  it("POSTs continue with the participant-derived actor", async () => {
    stubWith([
      [{ actor_id: "actor-7", },],
      { ok: true, },
      { data: [], pagination: {}, },
    ],);

    const host = makeHost(rows,);
    await dispatchRegenCommand(host, "/continue",);

    expect(calls[0]!.url,).toBe("http://localhost:3000/api/v1/chats/chat-1/participants",);
    expect(calls[1]!.url,).toBe("http://localhost:3000/api/v1/generation/continue",);
    expect(calls[1]!.options.body,).toEqual({
      chatId: "chat-1",
      messageId: "a-1",
      actorId: "actor-7",
    },);

    expect(host.shown.join(" ",),).toContain("actor actor-7",);
  });

  it("passes an explicit actor id straight through /continue", async () => {
    stubWith([{ ok: true, }, { data: [], pagination: {}, },],);
    await dispatchRegenCommand(makeHost(rows,), "/continue actor-3",);
    expect(calls,).toHaveLength(2,);
    expect(calls[0]!.options.body,).toEqual({
      chatId: "chat-1",
      messageId: "a-1",
      actorId: "actor-3",
    },);
  });

  it("navigates variants: GET list then PATCH index, wrapping prev", async () => {
    stubWith([
      VARIANTS,
      { id: "v-2", content: "third take", },
      { data: [], pagination: {}, },
    ],);

    const host = makeHost(rows,);
    await dispatchRegenCommand(host, "/variant prev",);

    expect(calls[0]!.url,).toBe("http://localhost:3000/api/v1/messages/a-1/variants",);
    expect(calls[1]!.url,).toBe("http://localhost:3000/api/v1/messages/a-1/variant",);
    expect(calls[1]!.options.method,).toBe("PATCH",);
    // First prev from the default cursor 0 wraps to the last variant.
    expect(calls[1]!.options.body,).toEqual({ variantIndex: 2, },);
    expect(host.shown.join(" ",),).toContain("3/3",);
  });

  it("steps next from the remembered cursor", async () => {
    stubWith([
      VARIANTS,
      { id: "v-1", content: "second take", },
      { data: [], pagination: {}, },
    ],);

    await dispatchRegenCommand(makeHost(rows,), "/variant next",);
    expect(calls[1]!.options.body,).toEqual({ variantIndex: 1, },);
  });

  it("rejects unknown variant directions without any request", async () => {
    stubWith([{},],);
    const host = makeHost(rows,);
    await dispatchRegenCommand(host, "/variant sideways",);
    expect(calls,).toEqual([],);
    expect(host.errors.join(" ",),).toContain("Usage: /variant prev|next",);
  });

  it("refuses /retry when no user message exists", async () => {
    stubWith([{},],);
    const host = makeHost([{ id: "a-1", role: "assistant", content: "x", },],);
    await dispatchRegenCommand(host, "/retry",);
    expect(calls,).toEqual([],);
    expect(host.errors,).toEqual(["No user message to retry.",],);
  });

  it("requires an active chat", async () => {
    stubWith([{},],);
    const host = makeHost(rows,);
    host.chatId = null;
    await dispatchRegenCommand(host, "/regen",);
    expect(calls,).toEqual([],);
    expect(host.errors,).toEqual(["No active chat.",],);
  });

  it("surfaces HTTP failures as transcript errors", async () => {
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({
        ok: false,
        error: new Error("boom",),
        status: 500,
        headers: new Headers(),
      },);
    };

    setFetch(fn,);
    setApiFetch(fn,);
    const host = makeHost(rows,);
    await dispatchRegenCommand(host, "/regen",);
    expect(host.shown.join(" ",),).toContain("Regen failed",);
  });

  it("rejects unknown variant directions without any request", async () => {
    stubWith([{},],);
    const host = makeHost(rows,);
    host.chatId = null;
    await dispatchRegenCommand(host, "/regen",);
    expect(calls,).toEqual([],);
    expect(host.errors,).toEqual(["No active chat.",],);
  });
});
