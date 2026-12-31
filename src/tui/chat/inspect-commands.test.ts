// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the read-only `/inspect` chat inspector command. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  dispatchInspectCommand,
  INSPECT_COMMANDS,
  setFetch,
} from "./inspect-commands";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Per-URL payload map; unlisted URLs resolve to the shared fallback. */
let payloads: Record<string, unknown> = {};
let fallback: unknown = undefined;
let failUrls: Record<string, string> = {};

/** Paths that fail with an HTTP status instead of a transport message. */
let failStatus: Record<string, number> = {};

const stubFetch = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
  calls.push({ url, options: options ?? {}, },);
  const path = url.replace(/^https?:\/\/[^/]+/, "",);
  if (path in failStatus) {
    return Promise.resolve({
      ok: false,
      status: failStatus[path]!,
      error: { message: "denied", },
      headers: new Headers(),
    },);
  }

  if (path in failUrls) {
    return Promise.resolve({ ok: false, error: { message: failUrls[path]!, }, headers: new Headers(), },);
  }

  const data = path in payloads ? payloads[path] : fallback;
  return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
};

/** Minimal host capturing transcript lines and errors. */
function makeHost(chatId: string | null = "chat-1",): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  const host: ChatHost & { shown: string[]; errors: string[] } = {
    requestRender: noop,
    chatId,
    messages: [] as ChatMessage[],
    isSending: false,
    sessionToken: "tok-1",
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

  return host;
}

const PARTICIPANTS = [
  {
    actor_id: "a-1",
    display_name: "GM",
    role_in_chat: "gm",
    talkativity: "high",
    initiative: 5,
    persona_id: "persona-9",
  },
  { actor_id: "a-2", display_name: "Player", role_in_chat: "member", },
  { actor_id: "a-3", display_name: "Zero", role_in_chat: "npc", initiative: 0, },
];

const TURN_ORDER = {
  turnOrder: {
    strategy: "round_robin",
    currentActorId: "a-1",
    nextActorId: "a-2",
    order: [
      { actor_id: "a-1", display_name: "GM", isCurrent: true, isNext: false, },
      { actor_id: "a-2", display_name: "Player", isCurrent: false, isNext: true, },
    ],
  },
};

const CHAT_DETAIL = {
  id: "chat-1",
  name: "The Long Night",
  type: "group",
  mode: "direct",
  turn_strategy: "round_robin",
  character_id: "char-7",
  world_id: "world-2",
  template_id: null,
  api_key: "never-rendered",
};

afterEach(() => {
  calls.length = 0;
  payloads = {};
  fallback = undefined;
  failUrls = {};
  failStatus = {};
  setFetch(safeFetch,);
},);

describe("inspect command registry", () => {
  it("registers /inspect for the completion strip", () => {
    expect(INSPECT_COMMANDS,).toEqual([{ name: "inspect", descriptionKey: "commands.inspect", },],);
  });
});

describe("dispatchInspectCommand", () => {
  it("ignores commands it does not own", async () => {
    setFetch(stubFetch,);
    const host = makeHost();
    await expect(dispatchInspectCommand(host, "/group",),).resolves.toBe(false,);
    expect(host.shown,).toEqual([],);
  });

  it("rejects unknown subcommands without fetching", async () => {
    setFetch(stubFetch,);
    payloads = {
      "/api/v1/chats/chat-1/participants": PARTICIPANTS,
      "/api/v1/chats/chat-1/turn-order": TURN_ORDER,
      "/api/v1/chats/chat-1": CHAT_DETAIL,
    };

    const host = makeHost();
    await expect(dispatchInspectCommand(host, "/inspect bogus",),).resolves.toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors[0],).toContain("Usage",);
    expect(host.shown,).toEqual([],);
  });

  it("errors when no chat is active", async () => {
    setFetch(stubFetch,);
    const host = makeHost(null,);
    await expect(dispatchInspectCommand(host, "/inspect",),).resolves.toBe(true,);
    expect(host.errors,).toEqual(["No active chat. Create or select a chat first.",],);
    expect(host.shown,).toEqual([],);
  });

  it("pins the three GET routes with auth and renders the digest", async () => {
    setFetch(stubFetch,);
    payloads = {
      "/api/v1/chats/chat-1/participants": PARTICIPANTS,
      "/api/v1/chats/chat-1/turn-order": TURN_ORDER,
      "/api/v1/chats/chat-1": CHAT_DETAIL,
    };

    const host = makeHost();
    await expect(dispatchInspectCommand(host, "/inspect",),).resolves.toBe(true,);

    expect(calls.map((c,) => `GET ${c.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/chats/chat-1/participants",
      "GET http://localhost:3000/api/v1/chats/chat-1/turn-order",
      "GET http://localhost:3000/api/v1/chats/chat-1",
    ],);

    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok-1", },);
    expect(calls[1]!.options.auth,).toEqual({ sessionToken: "tok-1", },);
    expect(calls[2]!.options.auth,).toEqual({ sessionToken: "tok-1", },);

    expect(host.errors,).toEqual([],);
    const block = host.shown[0]!;
    expect(block,).toContain("Chat inspection — chat-1",);
    expect(block,).toContain("-- GM (a-1) — gm, initiative 5, talkativity high, persona persona-9",);
    expect(block,).toContain("-- Player (a-2) — member",);
    // Numeric initiative renders even when it is 0.
    expect(block,).toContain("-- Zero (a-3) — npc, initiative 0",);
    expect(block,).toContain("-- turn order: round_robin | now: GM | next: Player",);
    expect(block,).toContain("> Player (a-2)",);
    expect(block,).toContain("title: The Long Night",);
    expect(block,).toContain("turn strategy: round_robin",);
    expect(block,).toContain("character: char-7",);
    // Absent/nullable values stay out of the digest.
    expect(block,).not.toContain("template",);
    // Never renders secret fields even when the payload carries them.
    expect(block,).not.toContain("never-rendered",);
    expect(block,).not.toContain("api_key",);
  });

  it("renders bare (non-enveloped) responses", async () => {
    setFetch(stubFetch,);
    payloads = {
      "/api/v1/chats/chat-1/participants": PARTICIPANTS,
      "/api/v1/chats/chat-1/turn-order": { turnOrder: null, },
      "/api/v1/chats/chat-1": { name: "Bare", type: "direct", mode: "direct", },
    };

    const host = makeHost();
    await dispatchInspectCommand(host, "/inspect",);
    const block = host.shown[0]!;
    expect(block,).toContain("-- turn order: (not set)",);
    expect(block,).toContain("title: Bare",);
  });

  it("degrades each failed section to its own unavailable row", async () => {
    setFetch(stubFetch,);
    failStatus = { "/api/v1/chats/chat-1/participants": 403, };
    failUrls = {
      "/api/v1/chats/chat-1/turn-order": "boom",
      "/api/v1/chats/chat-1": "boom",
    };

    const host = makeHost();
    await dispatchInspectCommand(host, "/inspect",);
    const block = host.shown[0]!;
    expect(block,).toContain("-- participants: -- unavailable (HTTP 403)",);
    expect(block,).toContain("-- turn order: -- unavailable (boom)",);
    expect(block,).toContain("-- settings: -- unavailable (boom)",);
    expect(host.errors,).toEqual([],);
  });

  it("keeps the digest to one system message", async () => {
    setFetch(stubFetch,);
    payloads = {
      "/api/v1/chats/chat-1/participants": PARTICIPANTS,
      "/api/v1/chats/chat-1/turn-order": TURN_ORDER,
      "/api/v1/chats/chat-1": CHAT_DETAIL,
    };

    const host = makeHost();
    await dispatchInspectCommand(host, "/inspect",);
    expect(host.shown.length,).toBe(1,);
  });
});
