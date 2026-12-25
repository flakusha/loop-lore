// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { chatPins, } from "./chat-pins";
import type { ChatPinRow, ChatState, } from "./types";

// chat-pins imports apiFetch from ./htmx; keep the double file-local under
// --isolate (mock.module is process-global in a shared worker).
let fetchCalls: { url: string }[] = [];
let fetchHandler: ((url: string,) => Response | Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string,) => {
      fetchCalls.push({ url, },);
      return fetchHandler ? await fetchHandler(url,) : new Response("{}", { status: 200, },);
    },
  }),);
}

afterEach(() => {
  fetchCalls = [];
  fetchHandler = null;
},);

type PinState = Partial<ChatState> & {
  _pins: ChatPinRow[];
  _pinsLoading: boolean;
  _pinsOpen: boolean;
};

/** @param id - pin id */
const pin = (id: string,): ChatPinRow => ({
  id,
  message_id: `m-${id}`,
  pinned_by: "u-1",
  pinned_at: "2026-01-01T00:00:00Z",
  content: "pinned text",
  role: "user",
  display_name: null,
});

/** @param activeChat - chat selected when the load starts */
const stateFor = (activeChat: string,): PinState => ({
  activeChat,
  _pins: [],
  _pinsLoading: false,
  _pinsOpen: false,
});

describeOrSkip("chatPins — loadPins", () => {
  test("loads the active chat pins and clears the loading flag", async () => {
    const p = pin("p1",);
    fetchHandler = () => Response.json({ data: [p,], }, { status: 200, },);
    const state = stateFor("chat-1",);

    await chatPins.loadPins!.call(state,);

    expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/pins",);
    expect(state._pins,).toEqual([p,],);
    expect(state._pinsLoading,).toBe(false,);
  });

  test("a stale load neither overwrites the current chat nor clears its loading flag", async () => {
    const oldGate = Promise.withResolvers<void>();
    const freshGate = Promise.withResolvers<void>();
    const stalePin = pin("stale",);
    const freshPin = pin("fresh",);
    fetchHandler = async (url,) => {
      if (url.includes("/chat-a/",)) { await oldGate.promise; }
      else { await freshGate.promise; }

      return Response.json({
        data: [url.includes("/chat-a/",) ? stalePin : freshPin,],
      }, { status: 200, },);
    };

    const state = stateFor("chat-a",);
    const stale = chatPins.loadPins!.call(state,);
    state.activeChat = "chat-b";
    const fresh = chatPins.loadPins!.call(state,);

    oldGate.resolve();
    await stale;
    expect(state._pins,).toEqual([],);
    expect(state._pinsLoading,).toBe(true,);

    freshGate.resolve();
    await fresh;
    expect(state._pins,).toEqual([freshPin,],);
    expect(state._pinsLoading,).toBe(false,);
    expect(fetchCalls.map((c,) => c.url),).toEqual([
      "/api/v1/chats/chat-a/pins",
      "/api/v1/chats/chat-b/pins",
    ],);
  });

  test("keeps existing pins and clears loading on a malformed body", async () => {
    const existing = pin("p1",);
    fetchHandler = () => new Response("not-json", { status: 200, },);
    const state = stateFor("chat-1",);
    state._pins = [existing,];

    await chatPins.loadPins!.call(state,);

    expect(state._pins,).toEqual([existing,],);
    expect(state._pinsLoading,).toBe(false,);
  });
},);
