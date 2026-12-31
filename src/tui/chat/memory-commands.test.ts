// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI /mem commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setGroupFetch, } from "./group-commands";
import {
  addMemory,
  carryMemory,
  deleteMemory,
  dispatchMemoryCommand,
  listMemories,
  MEMORY_COMMANDS,
  setFetch,
} from "./memory-commands";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Which module answers the next stubbed call, by path prefix. */
const stubRows: unknown[] = [];

/** Respond to every call with one shared payload (list calls get rows). */
function stub(
  participantsData: unknown,
  listData: unknown = { ok: true, },
  mutateData: unknown = listData,
): void {
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    const data = url.includes("/participants",)
      ? participantsData
      : (options?.method ?? "GET") === "GET"
      ? listData
      : mutateData;

    return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
  };

  setFetch(fn,);
  setGroupFetch(fn,);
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

/** One participants payload with an impersonated first participant. */
const participants = [
  { actor_id: "actor-b", display_name: "B", role_in_chat: "member", impersonate_actor_id: "actor-a", },
  { actor_id: "actor-b", display_name: "B", role_in_chat: "member", },
];

/** Two memory rows in server order (importance desc). */
const memories = [
  { id: "mem-1", content: "first memory", memory_type: "fact", importance: 3, pinned: true, },
  { id: "mem-2", content: "second memory", memory_type: null, importance: 1, pinned: false, },
];

afterEach(() => {
  calls.length = 0;
  stubRows.length = 0;
  setFetch(safeFetch,);
  setGroupFetch(safeFetch,);
},);

describe("memory API wrappers", () => {
  it("pins the request shapes and URLs of every route family", async () => {
    stub(memories,);
    await listMemories("actor-1", undefined, undefined,);
    await listMemories("actor-1", "fact", undefined,);
    await addMemory("actor-1", "remember this", undefined,);
    await deleteMemory("actor-1", "mem-1", undefined,);
    await carryMemory("actor-1", "mem-1", "chat-1", undefined,);

    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/actors/actor-1/memories",
      "GET http://localhost:3000/api/v1/actors/actor-1/memories?type=fact",
      "POST http://localhost:3000/api/v1/actors/actor-1/memories",
      "DELETE http://localhost:3000/api/v1/actors/actor-1/memories/mem-1",
      "POST http://localhost:3000/api/v1/actors/actor-1/memories/mem-1/carry",
    ],);

    expect(calls[2]!.options.body,).toEqual({ content: "remember this", },);
    expect(calls[4]!.options.body,).toEqual({ chatId: "chat-1", },);
    expect(calls[1]!.options.auth,).toBeUndefined();
  });
});

describe("dispatchMemoryCommand", () => {
  it("advertises its client commands", () => {
    expect(MEMORY_COMMANDS.map((c,) => c.name),).toContain("mem",);
  });

  it("returns false for commands it does not own", async () => {
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/polls",),).toBe(false,);
    expect(await dispatchMemoryCommand(host, "/memo list",),).toBe(false,);
    expect(await dispatchMemoryCommand(host, "/mem-x",),).toBe(false,);
    expect(host.shown,).toEqual([],);
  });

  it("shows usage for unknown subcommands without touching the network", async () => {
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem frobnicate",),).toBe(true,);
    expect(host.errors,).toHaveLength(1,);
    expect(host.errors[0],).toContain("Usage",);
    expect(calls,).toEqual([],);
  });

  it("shows an error when there is no active chat", async () => {
    const host = makeHost();
    host.chatId = null;
    expect(await dispatchMemoryCommand(host, "/mem",),).toBe(true,);
    expect(host.errors,).toHaveLength(1,);
    expect(calls,).toEqual([],);
  });

  it("shows an error when the chat has no participants", async () => {
    stub([],);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem",),).toBe(true,);
    expect(host.errors,).toHaveLength(1,);
  });

  it("lists memories as numbered rows with the active actor", async () => {
    stub(participants, memories,);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem",),).toBe(true,);

    expect(calls[0]!.url,).toContain("/chats/chat-1/participants",);
    expect(calls[1]!.url,).toContain("/actors/actor-a/memories",);
    expect(host.shown[0],).toContain("1. [pin] first memory [mem-1] (fact)",);
    expect(host.shown[0],).toContain("2. second memory [mem-2]",);
    expect(host.shown[0],).toContain("/mem delete <n> confirm",);
  });

  it("applies the ?type= filter from the list subcommand", async () => {
    stub(participants, [],);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem list fact",),).toBe(true,);
    expect(calls[1]!.url,).toContain("?type=fact",);
    expect(host.shown[0],).toBe("(none)",);
  });

  it("adds a memory with the given content", async () => {
    stub(participants, { id: "mem-new", content: "x", },);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem add remember the cake",),).toBe(true,);
    expect(calls.at(-1,)!.options.method,).toBe("POST",);
    expect(calls.at(-1,)!.options.body,).toEqual({ content: "remember the cake", },);
    expect(host.shown[0],).toContain("[mem-new]",);
  });

  it("rejects oversized add content before any request", async () => {
    stub(participants,);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, `/mem add ${"x".repeat(5001,)}`,),).toBe(true,);
    expect(host.errors,).toHaveLength(1,);
    expect(calls,).toHaveLength(1,);
  });

  it("requires usage when add has no content", async () => {
    stub(participants,);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem add",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage",);
    expect(calls,).toHaveLength(1,);
  });

  it("delete without confirm only prints the id, never DELETEs", async () => {
    stub(participants, memories,);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem delete 1",),).toBe(true,);
    expect(calls.map((call,) => call.options.method ?? "GET"),).not.toContain("DELETE",);
    expect(host.shown[0],).toContain("[mem-1]",);
    expect(host.shown[0],).toContain("confirm",);
    expect(host.errors,).toEqual([],);
  });

  it("delete with confirm resolves <n> against the listing and DELETEs", async () => {
    stub(participants, memories, { ok: true, },);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem delete 2 confirm",),).toBe(true,);
    expect(calls.at(-1,)!.options.method,).toBe("DELETE",);
    expect(calls.at(-1,)!.url,).toContain("/actors/actor-a/memories/mem-2",);
    expect(host.shown[0],).toContain("[mem-2] deleted.",);
  });

  it("delete reports an out-of-range number", async () => {
    stub(participants, memories,);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem delete 9 confirm",),).toBe(true,);
    expect(host.errors[0],).toContain("No memory #9",);
    expect(calls.map((call,) => call.options.method ?? "GET"),).not.toContain("DELETE",);
  });

  it("carry resolves <n> and posts the carry with the active chat id", async () => {
    stub(participants, memories, { ok: true, },);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem carry 1",),).toBe(true,);
    expect(calls.at(-1,)!.options.method,).toBe("POST",);
    expect(calls.at(-1,)!.url,).toContain("/actors/actor-a/memories/mem-1/carry",);
    expect(calls.at(-1,)!.options.body,).toEqual({ chatId: "chat-1", },);
    expect(host.shown[0],).toContain("[mem-1] carried",);
  });

  it("carry requires a numbered row", async () => {
    stub(participants,);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem carry oops",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage",);
    expect(calls,).toHaveLength(1,);
  });

  it("surfaces API failures through showError", async () => {
    const fail = <T,>(): Promise<FetchResult<T>> => Promise.resolve({ ok: false, error: new Error("boom",), },);
    setFetch(fail,);
    setGroupFetch(fail,);
    const host = makeHost();
    expect(await dispatchMemoryCommand(host, "/mem",),).toBe(true,);
    expect(host.errors[0],).toContain("boom",);
  });
});
