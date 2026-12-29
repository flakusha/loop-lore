// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI message-tools commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setApiFetch, } from "./api";
import {
  answerPendingMessage,
  createPoll,
  dismissPendingMessage,
  dispatchMessageToolsCommand,
  editMessage,
  getPendingMessage,
  getPoll,
  getSeen,
  listChatPolls,
  listPins,
  listReactions,
  markSeen,
  MESSAGE_TOOLS_COMMANDS,
  pinMessage,
  quickEmojis,
  setFetch,
  toggleReaction,
  unpinMessage,
  votePoll,
} from "./message-tools-commands";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Respond to every call with one shared payload. */
function stub(data: unknown,): void {
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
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

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
  setApiFetch(safeFetch,);
},);

describe("message-tools API wrappers", () => {
  it("pins the request shapes and URLs of every route family", async () => {
    stub({ ok: true, },);
    await quickEmojis(undefined,);
    await listReactions("m-1", undefined,);
    await toggleReaction("m-1", "👍", undefined,);
    await getPoll("m-1", undefined,);
    await createPoll("m-1", "Lunch?", ["Pizza", "Soup",], undefined,);
    await votePoll("m-1", 1, undefined,);
    await getSeen("m-1", undefined,);
    await markSeen("m-1", "processing", undefined,);
    await editMessage("m-1", "fixed", undefined,);
    await listChatPolls("chat-1", undefined,);
    await listPins("chat-1", undefined,);
    await pinMessage("chat-1", "m-1", undefined,);
    await unpinMessage("chat-1", "p-1", undefined,);
    await getPendingMessage("chat-1", undefined,);
    await answerPendingMessage("chat-1", "yes", undefined,);
    await dismissPendingMessage("chat-1", undefined,);

    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/messages/quick-emojis",
      "GET http://localhost:3000/api/v1/messages/m-1/reactions",
      "POST http://localhost:3000/api/v1/messages/m-1/reactions",
      "GET http://localhost:3000/api/v1/messages/m-1/poll",
      "POST http://localhost:3000/api/v1/messages/m-1/poll",
      "POST http://localhost:3000/api/v1/messages/m-1/poll/vote",
      "GET http://localhost:3000/api/v1/messages/m-1/seen",
      "POST http://localhost:3000/api/v1/messages/m-1/seen",
      "PATCH http://localhost:3000/api/v1/messages/m-1",
      "GET http://localhost:3000/api/v1/chats/chat-1/polls",
      "GET http://localhost:3000/api/v1/chats/chat-1/pins",
      "POST http://localhost:3000/api/v1/chats/chat-1/pins",
      "DELETE http://localhost:3000/api/v1/chats/chat-1/pins/p-1",
      "GET http://localhost:3000/api/v1/chats/chat-1/pending-message",
      "POST http://localhost:3000/api/v1/chats/chat-1/pending-message/answer",
      "DELETE http://localhost:3000/api/v1/chats/chat-1/pending-message",
    ],);

    expect(calls[2]!.options.body,).toEqual({ emoji: "👍", },);
    expect(calls[4]!.options.body,).toEqual({ question: "Lunch?", options: ["Pizza", "Soup",], multi: false, },);
    expect(calls[5]!.options.body,).toEqual({ optionIdx: 1, },);
    expect(calls[7]!.options.body,).toEqual({ state: "processing", },);
    expect(calls[8]!.options.body,).toEqual({ content: "fixed", },);
    expect(calls[11]!.options.body,).toEqual({ messageId: "m-1", },);
    expect(calls[14]!.options.body,).toEqual({ answer: "yes", },);
  });
});

describe("dispatchMessageToolsCommand", () => {
  const rows: ChatMessage[] = [
    { id: "m-1", role: "user", content: "first", },
    { id: "m-2", role: "assistant", content: "reply", },
  ];

  it("advertises its client commands", () => {
    expect(MESSAGE_TOOLS_COMMANDS.map((c,) => c.name),).toContain("react",);
    expect(MESSAGE_TOOLS_COMMANDS.map((c,) => c.name),).toContain("pending",);
  });

  it("returns false for commands it does not own", async () => {
    stub({ ok: true, },);
    expect(await dispatchMessageToolsCommand(makeHost(rows,), "/fork",),).toBe(false,);
    expect(calls.length,).toBe(0,);
  });

  it("lists numbered quick emojis then toggles by number", async () => {
    stub(["👍", "❤️",],);
    const host = makeHost(rows,);
    expect(await dispatchMessageToolsCommand(host, "/react",),).toBe(true,);
    expect(host.shown[0],).toContain("1. 👍",);

    calls.length = 0;
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      const payload = url.endsWith("/quick-emojis",) ? ["👍", "❤️",] : { toggled: true, emoji: "❤️", };
      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    setApiFetch(fn,);
    expect(await dispatchMessageToolsCommand(host, "/react 2",),).toBe(true,);
    const toggle = calls.find((c,) => c.url.endsWith("/api/v1/messages/m-2/reactions",))!;
    expect(toggle.options.body,).toEqual({ emoji: "❤️", },);
    expect(host.shown[1],).toContain("Added reaction ❤️",);
  });

  it("lists numbered pins and unpins the selected row", async () => {
    stub({ data: [{ id: "p-9", message_id: "m-1", content: "pinned text", display_name: "A", },], },);
    const host = makeHost(rows,);
    expect(await dispatchMessageToolsCommand(host, "/pins",),).toBe(true,);
    calls.length = 0;
    expect(await dispatchMessageToolsCommand(host, "/unpin 1",),).toBe(true,);
    expect(calls.at(-1,)!.url,).toEndWith("/api/v1/chats/chat-1/pins/p-9",);
    expect(calls.at(-1,)!.options.method,).toBe("DELETE",);
  });

  it("edits the last user message and answers a pending question", async () => {
    stub({ ok: true, },);
    const host = makeHost(rows,);
    expect(await dispatchMessageToolsCommand(host, "/edit corrected",),).toBe(true,);
    expect(calls[0]!.url,).toEndWith("/api/v1/messages/m-1",);
    expect(calls[0]!.options.method,).toBe("PATCH",);
    expect(calls[0]!.options.body,).toEqual({ content: "corrected", },);
    calls.length = 0;
    expect(await dispatchMessageToolsCommand(host, "/answer yes",),).toBe(true,);
    expect(calls[0]!.url,).toEndWith("/api/v1/chats/chat-1/pending-message/answer",);
    expect(calls[0]!.options.body,).toEqual({ answer: "yes", },);
  });
});
