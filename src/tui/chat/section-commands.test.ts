// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI sections commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setApiFetch, } from "./api";
import {
  assignMessageSection,
  createSection,
  dispatchSectionCommand,
  listSections,
  recentMessages,
  SECTION_COMMANDS,
  setFetch,
} from "./section-commands";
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

/** Respond with one payload per call, matched by URL substring, consumed in order. */
function stubSequence(responses: Array<{ match: string; data: unknown }>,): void {
  const pending = [...responses,];
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    const index = pending.findIndex((response,) => url.includes(response.match,));
    const hit = index >= 0 ? pending.splice(index, 1,)[0] : undefined;
    return Promise.resolve({ ok: true, data: (hit?.data ?? null) as T, status: 200, headers: new Headers(), },);
  };

  setFetch(fn,);
  setApiFetch(fn,);
}

const SECTION_ROWS = [
  { id: "sec-1", label: "Act I", sort_index: 1, },
  { id: "sec-2", label: "Act II", sort_index: 2, },
];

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

function msg(id: string,): ChatMessage {
  return { id, role: "user", content: `content ${id}`, };
}

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
  setApiFetch(safeFetch,);
},);

describe("sections API wrappers", () => {
  it("pins the request shapes and URLs of every route", async () => {
    stub(SECTION_ROWS,);
    await listSections("chat-1", undefined,);
    expect(calls[0]?.url,).toEndWith("/api/v1/chats/chat-1/sections",);
    expect(calls[0]?.options.method,).toBe("GET",);

    calls.length = 0;
    stub({ id: "sec-new", },);
    await createSection("chat-1", "Act III", undefined,);
    expect(calls[0]?.url,).toEndWith("/api/v1/chats/chat-1/sections",);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ label: "Act III", },);

    calls.length = 0;
    stub({ ok: true, section_id: "sec-2", },);
    await assignMessageSection("chat-1", "msg-9", "sec-2", undefined,);
    expect(calls[0]?.url,).toEndWith("/api/v1/chats/chat-1/messages/msg-9/section",);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ sectionId: "sec-2", },);
  });
});

describe("dispatchSectionCommand", () => {
  it("does not own other commands or a missing chat", async () => {
    const host = makeHost();
    expect(await dispatchSectionCommand(host, "/pins",),).toBe(false,);
    expect(await dispatchSectionCommand(host, "/sectionsx add x",),).toBe(false,);
    expect(host.errors,).toEqual([],);

    host.chatId = null;
    expect(await dispatchSectionCommand(host, "/sections",),).toBe(true,);
    expect(host.errors[0],).toContain("No active chat",);
  });

  it("lists sections as numbered rows with the usage hint", async () => {
    stub(SECTION_ROWS,);
    const host = makeHost();
    expect(await dispatchSectionCommand(host, "/sections",),).toBe(true,);
    expect(host.shown[0],).toContain("1. Act I (#1) [sec-1]",);
    expect(host.shown[0],).toContain("2. Act II (#2) [sec-2]",);
    expect(host.shown[0],).toContain("/sections add <name>",);
    expect(host.errors,).toEqual([],);
  });

  it("adds a section then re-lists", async () => {
    stubSequence([
      { match: "/sections", data: { id: "sec-new", }, },
      { match: "/sections", data: SECTION_ROWS, },
    ],);

    const host = makeHost();
    expect(await dispatchSectionCommand(host, "/sections add Act III",),).toBe(true,);
    expect(calls[0]?.options.body,).toEqual({ label: "Act III", },);
    expect(host.shown[0],).toBe("Section created.",);
    expect(host.shown[1],).toContain("1. Act I (#1) [sec-1]",);
    expect(host.errors,).toEqual([],);
  });

  it("rejects /sections add without a name", async () => {
    const host = makeHost();
    expect(await dispatchSectionCommand(host, "/sections add",),).toBe(true,);
    expect(host.errors,).toEqual(["Usage: /sections add <name>",],);
    expect(calls,).toEqual([],);
  });

  it("assigns the nth recent message to the nth listed section and re-lists", async () => {
    stubSequence([
      { match: "/sections", data: SECTION_ROWS, },
      { match: "/messages", data: { ok: true, section_id: "sec-2", }, },
      { match: "messages?page", data: { data: [], pagination: { totalPages: 1, }, }, },
      { match: "/sections", data: SECTION_ROWS, },
    ],);

    const host = makeHost([msg("old-1",), msg("new-1",), msg("new-2",),],);
    expect(await dispatchSectionCommand(host, "/sections assign 3 2",),).toBe(true,);
    expect(calls[1]?.url,).toEndWith("/api/v1/chats/chat-1/messages/new-2/section",);
    expect(calls[1]?.options.body,).toEqual({ sectionId: "sec-2", },);
    expect(host.shown[0],).toBe('Message #3 assigned to section "Act II".',);
    expect(host.shown[1],).toContain("1. Act I (#1) [sec-1]",);
    expect(host.errors,).toEqual([],);
  });

  it("errors on out-of-range section and message numbers and on malformed args", async () => {
    stubSequence([
      { match: "/sections", data: SECTION_ROWS, },
      { match: "/sections", data: SECTION_ROWS, },
    ],);

    const host = makeHost([msg("m-1",),],);

    expect(await dispatchSectionCommand(host, "/sections assign 1 9",),).toBe(true,);
    expect(host.errors,).toEqual(["No section #9. Run /sections to list.",],);

    host.errors.length = 0;
    expect(await dispatchSectionCommand(host, "/sections assign 9 1",),).toBe(true,);
    expect(host.errors[0],).toContain("No message #9",);

    host.errors.length = 0;
    expect(await dispatchSectionCommand(host, "/sections assign x 1",),).toBe(true,);
    expect(host.errors,).toEqual(["Usage: /sections assign <msgN> <sectionN>",],);
    expect(calls.length,).toBe(2,); // each ranged lookup hit the API once
  });

  it("shows usage for unknown subcommands without fetching", async () => {
    const host = makeHost();
    expect(await dispatchSectionCommand(host, "/sections reorder 1 2",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage: /sections",);
    expect(calls,).toEqual([],);
  });

  it("windows recent messages to the last 20", () => {
    const host = makeHost(Array.from({ length: 25, }, (_, i,) => msg(`m-${i + 1}`,),),);
    const window = recentMessages(host,);
    expect(window.length,).toBe(20,);
    expect(window[0]?.id,).toBe("m-6",);
    expect(window[19]?.id,).toBe("m-25",);
  });

  it("exports exactly one descriptor for the completion strip", () => {
    expect(SECTION_COMMANDS.length,).toBe(1,);
    expect(SECTION_COMMANDS[0]?.name,).toBe("sections",);
  });
});
