// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeEach, describe, expect, test as bunTest, } from "bun:test";
import "./i18n.test-helper";
import { Value, } from "@sinclair/typebox/value";
import { chatPendingMessage, PendingMessageStateSchema, } from "./chat-pending-message";
import type { ChatState, } from "./types";

// Serial: these tests swap the ambient apiFetch global.
const test = bunTest.serial;

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
const globals = globalThis as { apiFetch?: ApiFetchMock };
const originalFetch = globals.apiFetch;
let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  globals.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };
},);

afterEach(() => {
  globals.apiFetch = originalFetch;
},);

afterAll(() => {
  globals.apiFetch = originalFetch;
},);

interface Host {
  activeChat: string | null;
  pendingMessage: { askId: string; question: string; createdAt: string } | null;
  pendingMessageAnswer: string;
  $refs: { messageInput: { value: string; focus(): void } };
  autoResize(): void;
  focused: number;
  toasts: { type: string; message: string }[];
  $dispatch(event: string, detail?: unknown,): void;
  applyPendingMessageState(raw: string,): void;
}

function host(): Host {
  const h: Host = {
    activeChat: "chat-1",
    pendingMessage: { askId: "a1", question: "Which path?", createdAt: "2026-12-13T00:00:00.000Z", },
    pendingMessageAnswer: "",
    $refs: {
      messageInput: {
        value: "",
        focus() {
          h.focused += 1;
        },
      },
    },
    autoResize: () => {},
    focused: 0,
    toasts: [],
    $dispatch(event, detail,) {
      if (event === "show-toast") { h.toasts.push(detail as Host["toasts"][number],); }
    },
    applyPendingMessageState: chatPendingMessage.applyPendingMessageState!,
  };

  return h;
}

const state = (h: Host,) => h as unknown as ChatState;
const FRAME = JSON.stringify({
  chatId: "chat-1",
  pending: { askId: "a1", question: "Which path?", createdAt: "2026-12-13T00:00:00.000Z", },
},);

describe("chatPendingMessage — composer state transitions", () => {
  describe("PendingMessageStateSchema", () => {
    test("accepts null and populated pending shapes", () => {
      expect(Value.Check(PendingMessageStateSchema, { chatId: "c1", pending: null, },),).toBe(true,);
      expect(Value.Check(PendingMessageStateSchema, {
        chatId: "c1",
        pending: { askId: "a1", question: "?", createdAt: "2026-01-01", },
      },),).toBe(true,);
    });

    test("rejects malformed shapes", () => {
      expect(Value.Check(PendingMessageStateSchema, { chatId: "c1", },),).toBe(false,);
      expect(Value.Check(PendingMessageStateSchema, { chatId: 1, pending: null, },),).toBe(false,);
      expect(Value.Check(PendingMessageStateSchema, { chatId: "c1", pending: { askId: "a1", }, },),).toBe(false,);
    });
  });

  test("applies a control frame and clears the answer draft when resolved", () => {
    const h = host();
    h.pendingMessage = null;
    h.pendingMessageAnswer = "stale";
    chatPendingMessage.applyPendingMessageState!.call(state(h,), FRAME,);
    expect(h.pendingMessage,).toMatchObject({ question: "Which path?", },);

    chatPendingMessage.applyPendingMessageState!.call(
      state(h,),
      JSON.stringify({ chatId: "chat-1", pending: null, },),
    );

    expect(h.pendingMessage,).toBeNull();
    expect(h.pendingMessageAnswer,).toBe("",);
  });

  test("answers through the route once and clears the banner", async () => {
    const h = host();
    h.pendingMessageAnswer = "  Left  ";
    await chatPendingMessage.answerPendingMessage!.call(state(h,),);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe("/api/v1/chats/chat-1/pending-message/answer",);
    expect(calls[0]!.opts?.method,).toBe("POST",);
    expect(JSON.parse(String(calls[0]!.opts?.body,),),).toEqual({ answer: "Left", },);
    expect(h.pendingMessage,).toBeNull();
    expect(h.pendingMessageAnswer,).toBe("",);
    expect(h.toasts[0]!.type,).toBe("success",);
  });

  test("keeps the banner when the answer is refused", async () => {
    const h = host();
    h.pendingMessageAnswer = "Left";
    handler = async () => Response.json({ message: "conflict", }, { status: 409, },);
    await chatPendingMessage.answerPendingMessage!.call(state(h,),);
    expect(h.pendingMessage?.question,).toBe("Which path?",);
    expect(h.pendingMessageAnswer,).toBe("Left",);
    expect(h.toasts[0]!.type,).toBe("error",);
  });

  test("edit copies the question into the composer; remove dismisses", async () => {
    const h = host();
    chatPendingMessage.editPendingMessage!.call(state(h,),);
    expect(h.$refs.messageInput.value,).toBe("Which path?",);
    expect(h.focused,).toBe(1,);
    expect(h.pendingMessage?.askId,).toBe("a1",);

    await chatPendingMessage.removePendingMessage!.call(state(h,),);
    expect(calls[0]!.url,).toBe("/api/v1/chats/chat-1/pending-message",);
    expect(calls[0]!.opts?.method,).toBe("DELETE",);
    expect(h.pendingMessage,).toBeNull();
    expect(h.pendingMessageAnswer,).toBe("",);
    expect(h.toasts[0]!.type,).toBe("success",);
  });

  test("re-fetches the parked question on chat activation", async () => {
    const h = host();
    h.pendingMessage = null;
    handler = async () =>
      Response.json({
        chatId: "chat-1",
        pending: { askId: "a2", question: "Re-fetched?", createdAt: "2026-12-13T00:00:00.000Z", },
      },);

    await chatPendingMessage.loadPendingMessage!.call(state(h,), "chat-1",);

    expect(calls[0]!.url,).toBe("/api/v1/chats/chat-1/pending-message",);
    expect(h.pendingMessage,).toMatchObject({ askId: "a2", question: "Re-fetched?", },);
  });

  test("ignores a stale re-fetch after the user switched chats", async () => {
    const h = host();
    h.pendingMessage = null;
    handler = async () => {
      h.activeChat = "chat-2";
      return Response.json({
        chatId: "chat-1",
        pending: { askId: "a3", question: "Stale?", createdAt: "2026-12-13T00:00:00.000Z", },
      },);
    };

    await chatPendingMessage.loadPendingMessage!.call(state(h,), "chat-1",);

    expect(h.pendingMessage,).toBeNull();
  });
});
