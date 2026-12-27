// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";

import { chatSendMethods, } from "./chat-send";
import { chatWritability, } from "./chat-writability";

interface Host {
  [key: string]: unknown;
  activeChat: string | null;
  userRole: string;
  currentChat: { created_by?: string } | null;
  _owners: string[];
  _participants: { actor_id: string }[];
  fetchedUrls: string[];
}

const canWriteToChat = Object.getOwnPropertyDescriptor(chatWritability, "canWriteToChat",)!
  .get as (this: Host,) => boolean;

const sendMessage = chatSendMethods.sendMessage as unknown as (this: Host,) => Promise<void>;

const originalUserId = globalThis.__USER_ID;

function freshHost(overrides: Partial<Host> = {},): Host {
  const host: Host = {
    activeChat: "chat-1",
    userRole: "user",
    currentChat: null,
    _owners: [],
    _participants: [],
    fetchedUrls: [],
  };

  Object.assign(host, overrides,);
  return host;
}

beforeEach(() => {
  globalThis.__USER_ID = "user-1";
},);

afterEach(() => {
  globalThis.__USER_ID = originalUserId;
},);

describe("chatWritability.canWriteToChat", () => {
  test("is false while the membership signals are unknown (loading)", () => {
    const host = freshHost({ _participants: [], _owners: [], currentChat: null, },);
    expect(canWriteToChat.call(host,),).toBe(false,);
  });

  test("is false without an active chat", () => {
    const host = freshHost({ activeChat: null, },);
    expect(canWriteToChat.call(host,),).toBe(false,);
  });

  test("is false for a non-member viewer of a public chat", () => {
    const host = freshHost({ _participants: [{ actor_id: "someone-else", },], },);
    expect(canWriteToChat.call(host,),).toBe(false,);
  });

  test("is false without a session user id", () => {
    globalThis.__USER_ID = undefined;
    const host = freshHost({ _participants: [{ actor_id: "user-1", },], },);
    expect(canWriteToChat.call(host,),).toBe(false,);
  });

  test("is true for a participant", () => {
    const host = freshHost({ _participants: [{ actor_id: "user-1", },], },);
    expect(canWriteToChat.call(host,),).toBe(true,);
  });

  test("is true for a listed chat owner", () => {
    const host = freshHost({ _owners: ["user-1",], },);
    expect(canWriteToChat.call(host,),).toBe(true,);
  });

  test("is true for the chat creator", () => {
    const host = freshHost({ currentChat: { created_by: "user-1", }, },);
    expect(canWriteToChat.call(host,),).toBe(true,);
  });

  test("is true for an admin role without membership", () => {
    const host = freshHost({ userRole: "admin", },);
    expect(canWriteToChat.call(host,),).toBe(true,);
  });
});

describe("chatSendMethods.sendMessage writability guard", () => {
  test("does not fetch when the viewer cannot write", async () => {
    const host = freshHost();
    Object.assign(host, chatSendMethods,);
    host.fetchedUrls = [];
    const scope = host as unknown as Record<string, unknown>;
    scope.$refs = { messageInput: { value: "hello", } as unknown, };
    scope.pendingAssets = [];
    scope.requireActiveChat = () => true;
    scope.interceptSlashSend = undefined;
    globalThis.fetch = (async (input: unknown,) => {
      host.fetchedUrls.push(String(input,),);
      return new Response("{}", { status: 200, },);
    }) as typeof fetch;

    await sendMessage.call(host,);

    expect(host.fetchedUrls,).toEqual([],);
  });
});
