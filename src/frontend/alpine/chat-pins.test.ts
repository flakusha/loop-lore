// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { chatPins, } from "./chat-pins";

// ── Mock apiFetch ──
const fetchCalls: { url: string; opts: RequestInit }[] = [];
let fetchHandler: ((url: string, opts: RequestInit,) => Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts: opts ?? {}, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      return fetchHandler(url, opts ?? {},);
    },
  }),);
}

const makeCtx = (overrides: Record<string, unknown> = {},) =>
  Object.assign(Object.create(chatPins,), {
    activeChat: "chat-1" as string | null,
    _pins: [] as Record<string, unknown>[],
    _pinsLoading: false,
    _pinsOpen: false,
    ...overrides,
  },);

afterEach(() => {
  fetchCalls.length = 0;
  fetchHandler = null;
},);

describeOrSkip("chatPins.loadPins", () => {
  test("loads pins for the active chat", async () => {
    fetchHandler = async () => Response.json({ data: [{ id: "p1", messageId: "m1", },], }, { status: 200, },);
    const ctx = makeCtx();
    await chatPins.loadPins!.call(ctx,);
    expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/pins",);
    expect(ctx._pins,).toHaveLength(1,);
    expect(ctx._pinsLoading,).toBe(false,);
  });

  test("ignores a stale response after switching chats mid-flight", async () => {
    let resolveFetch!: (res: Response,) => void;
    fetchHandler = () =>
      new Promise<Response>((resolve,) => {
        resolveFetch = resolve;
      },);

    const ctx = makeCtx();
    const pending = chatPins.loadPins!.call(ctx,);
    ctx.activeChat = "chat-2";
    resolveFetch(Response.json({ data: [{ id: "p1", messageId: "m1", },], }, { status: 200, },),);
    await pending;
    expect(ctx._pins,).toEqual([],);
    expect(ctx._pinsLoading,).toBe(true,);
  });

  test("no-ops without an active chat", async () => {
    const ctx = makeCtx({ activeChat: null, },);
    await chatPins.loadPins!.call(ctx,);
    expect(fetchCalls,).toHaveLength(0,);
    expect(ctx._pinsLoading,).toBe(false,);
  });
},);
