// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI turn-order commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setApiFetch, } from "./api";
import {
  dispatchTurnCommand,
  listTurnOrder,
  setFetch,
  setInitiative,
  sortParticipants,
  TURN_COMMANDS,
} from "./turn-commands";
import type { TurnParticipant, } from "./turn-commands";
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

const participants: TurnParticipant[] = [
  { actor_id: "a-2", display_name: "Bob", role_in_chat: "ai", initiative: 5, },
  { actor_id: "a-1", display_name: "Ann", role_in_chat: "narrator", initiative: null, },
  { actor_id: "a-3", display_name: "Cid", role_in_chat: "npc", initiative: 2.5, },
];

describe("turn API wrappers", () => {
  it("pins the request shapes and URLs of both routes", async () => {
    stub(participants,);
    await listTurnOrder("chat-1", undefined,);
    await setInitiative("chat-1", "a-1", 3, undefined,);

    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/chats/chat-1/participants",
      "PUT http://localhost:3000/api/v1/chats/chat-1/participants/a-1",
    ],);

    expect(calls[1]!.options.body,).toEqual({ initiative: 3, },);
  });

  it("sorts participants narrator/ai/npc first, then actor id", () => {
    expect(sortParticipants(participants,).map((p,) => p.actor_id),).toEqual(["a-1", "a-2", "a-3",],);
  });
});

describe("dispatchTurnCommand", () => {
  it("advertises its client command", () => {
    expect(TURN_COMMANDS.map((c,) => c.name),).toContain("turn",);
  });

  it("returns false for commands it does not own", async () => {
    stub(participants,);
    expect(await dispatchTurnCommand(makeHost([],), "/fork",),).toBe(false,);
    expect(calls.length,).toBe(0,);
  });

  it("lists numbered participants with their initiative", async () => {
    stub(participants,);
    const host = makeHost([],);
    expect(await dispatchTurnCommand(host, "/turn",),).toBe(true,);
    expect(host.shown[0],).toContain("1. Ann (narrator) — initiative: none",);
    expect(host.shown[0],).toContain("2. Bob (ai) — initiative: 5",);
    expect(host.shown[0],).toContain("3. Cid (npc) — initiative: 2.5",);
    expect(host.shown[0],).toContain("/turn set <n> <initiative>",);
  });

  it("sets initiative for the listed row by display order, then re-lists", async () => {
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      const data: unknown = (options?.method ?? "GET") === "PUT"
        ? { ok: true, }
        : participants.map((p,) => p.actor_id === "a-3" ? { ...p, initiative: 9, } : p);

      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    setApiFetch(fn,);
    const host = makeHost([],);
    expect(await dispatchTurnCommand(host, "/turn set 3 9",),).toBe(true,);

    const patch = calls.find((call,) => call.options.method === "PUT");
    expect(patch,).toBeDefined();
    expect(patch!.url,).toEndWith("/api/v1/chats/chat-1/participants/a-3",);
    expect(patch!.options.body,).toEqual({ initiative: 9, },);
    expect(host.shown,).toContain("Initiative for Cid set to 9.",);
    expect(host.shown.at(-1,),).toContain("3. Cid (npc) — initiative: 9",);
    expect(host.errors,).toEqual([],);
  });

  it("rejects malformed set syntax and out-of-range rows", async () => {
    stub(participants,);
    const host = makeHost([],);
    expect(await dispatchTurnCommand(host, "/turn set",),).toBe(true,);
    expect(host.errors,).toEqual(["Usage: /turn set <n> <initiative>",],);

    host.errors.length = 0;
    expect(await dispatchTurnCommand(host, "/turn set 9 4",),).toBe(true,);
    expect(host.errors,).toEqual(["No participant 9. Run /turn to list.",],);
  });

  it("rejects unknown subcommands without fetching", async () => {
    stub(participants,);
    const host = makeHost([],);
    expect(await dispatchTurnCommand(host, "/turn bogus",),).toBe(true,);
    expect(calls.length,).toBe(0,);
    expect(host.errors[0],).toContain("Usage",);
  });

  it("shows API failures instead of throwing", async () => {
    const fn = <T,>(): Promise<FetchResult<T>> => Promise.resolve({ ok: false, error: { message: "boom", }, },);
    setFetch(fn,);
    setApiFetch(fn,);
    const host = makeHost([],);
    expect(await dispatchTurnCommand(host, "/turn",),).toBe(true,);
    expect(host.errors,).toEqual(["Turn order failed: boom",],);
  });
});
