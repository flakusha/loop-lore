// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { chatMusicLinks, } from "./chat-music-links";

const test = bunTest.serial;

let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;
const fetchCalls: { url: string; opts: RequestInit }[] = [];

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts: opts ?? {}, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      return fetchHandler(url, opts ?? {},);
    },
  }),);
}

afterEach(() => {
  fetchHandler = null;
  fetchCalls.length = 0;
},);

function makeState(overrides: Record<string, unknown> = {},): any {
  return {
    activeChat: "chat-a",
    _musicLinks: [],
    _musicLinksLoading: false,
    _musicLinksConfirmDelete: null,
    _musicLinkUrl: "",
    _musicLinkError: "",
    _musicLinkSaving: false,
    loadMusicLinks: mock(async () => {},),
    ...overrides,
  };
}

describeOrSkip("chatMusicLinks — post-await chat switch guard", () => {
  test("does not clear the input or reload links after switching chats mid-flight", async () => {
    const gate = Promise.withResolvers<Response>();
    fetchHandler = () => gate.promise;
    const state = {
      activeChat: "chat-a" as string | null,
      _musicLinkUrl: "https://example.com/song",
      _musicLinkError: "",
      _musicLinkSaving: true,
      _musicLinks: [],
      _musicLinksLoading: false,
      loadMusicLinks: mock(async () => {},),
    };

    const pending = chatMusicLinks.addMusicLink!.call(state,);
    state.activeChat = "chat-b";
    gate.resolve(Response.json({ ok: true, },),);
    await pending;

    expect(state._musicLinkUrl,).toBe("https://example.com/song",);
    expect(state._musicLinkError,).toBe("",);
    // The stale save leaves the switched-to chat's saving flag alone.
    expect(state._musicLinkSaving,).toBe(true,);
    expect(state.loadMusicLinks,).not.toHaveBeenCalled();
  });

  test("loads links for the active chat and clears loading", async () => {
    fetchHandler = () => Response.json({ data: [{ id: "m1", url: "https://example.com/a", },], },);
    const state = makeState();

    await chatMusicLinks.loadMusicLinks!.call(state,);

    expect(fetchCalls[0]!.url,).toBe("/api/v1/chats/chat-a/music-links",);
    expect(state._musicLinks,).toHaveLength(1,);
    expect(state._musicLinksLoading,).toBe(false,);
  });

  test("ignores non-ok and malformed load responses without mutating links", async () => {
    const state = makeState();
    fetchHandler = () => new Response("nope", { status: 500, },);
    await chatMusicLinks.loadMusicLinks!.call(state,);
    expect(state._musicLinks,).toEqual([],);
    expect(state._musicLinksLoading,).toBe(false,);

    fetchHandler = async () => ({ ok: true, json: async () => null, }) as unknown as Response;
    await chatMusicLinks.loadMusicLinks!.call(state,);
    expect(state._musicLinks,).toEqual([],);
    expect(state._musicLinksLoading,).toBe(false,);
  });

  test("skips loads and saves without an active chat", async () => {
    const state = makeState({ activeChat: null, _musicLinkUrl: "https://example.com/a", },);
    await chatMusicLinks.loadMusicLinks!.call(state,);
    await chatMusicLinks.addMusicLink!.call(state,);
    await chatMusicLinks.deleteMusicLink!.call(state, "m1",);
    expect(fetchCalls,).toEqual([],);
  });

  test("posts a trimmed URL, clears the input and reloads on success", async () => {
    fetchHandler = () => Response.json({ ok: true, },);
    const state = makeState({ _musicLinkUrl: "  https://example.com/a  ", },);

    await chatMusicLinks.addMusicLink!.call(state,);

    expect(fetchCalls,).toHaveLength(1,);
    expect(fetchCalls[0]!.opts.method,).toBe("POST",);
    expect(JSON.parse(String(fetchCalls[0]!.opts.body,),),).toEqual({ url: "https://example.com/a", },);
    expect(state._musicLinkUrl,).toBe("",);
    expect(state.loadMusicLinks,).toHaveBeenCalledTimes(1,);
    expect(state._musicLinkSaving,).toBe(false,);
  });

  test("surfaces server and network errors from addMusicLink", async () => {
    const state = makeState({ _musicLinkUrl: "https://example.com/a", },);
    fetchHandler = () => Response.json({ error: "blocked", }, { status: 400, },);
    await chatMusicLinks.addMusicLink!.call(state,);
    expect(state._musicLinkError,).toBe("blocked",);
    expect(state._musicLinkSaving,).toBe(false,);

    fetchHandler = () => Promise.reject(new Error("offline",),);
    await chatMusicLinks.addMusicLink!.call(state,);
    expect(state._musicLinkError,).toBe("Network error",);
    expect(state._musicLinkSaving,).toBe(false,);
  });

  test("toggles the panel and confirms/deletes a music link", async () => {
    const store = { showMusicLinksPanel: false, };
    (globalThis as Record<string, unknown>)["window"] = { Alpine: { store: () => store, }, };
    fetchHandler = () => Response.json({ ok: true, },);
    const state = makeState({ _musicLinkUrl: "x", _musicLinksConfirmDelete: "m1", },);

    chatMusicLinks.toggleMusicLinksPanel!.call(state,);
    expect(store.showMusicLinksPanel,).toBe(true,);
    expect(state._musicLinkUrl,).toBe("",);
    expect(state._musicLinksConfirmDelete,).toBeNull();
    await Promise.resolve();
    expect(state.loadMusicLinks,).toHaveBeenCalledTimes(1,);

    chatMusicLinks.confirmDeleteMusicLink!.call(state, "m2",);
    expect(state._musicLinksConfirmDelete,).toBe("m2",);
    await chatMusicLinks.deleteMusicLink!.call(state, "m2",);
    expect(fetchCalls.at(-1,)!.url,).toBe("/api/v1/music-links/m2",);
    expect(fetchCalls.at(-1,)!.opts.method,).toBe("DELETE",);
    expect(state._musicLinksConfirmDelete,).toBeNull();
    expect(state.loadMusicLinks,).toHaveBeenCalledTimes(2,);
    delete (globalThis as Record<string, unknown>)["window"];
  });

  test("ignores stale delete responses and network errors", async () => {
    const state = makeState({ _musicLinksConfirmDelete: "m2", },);
    const gate = Promise.withResolvers<Response>();
    fetchHandler = () => gate.promise;
    const pending = chatMusicLinks.deleteMusicLink!.call(state, "m2",);
    state.activeChat = "chat-b";
    gate.resolve(Response.json({ ok: true, },),);
    await pending;
    expect(state._musicLinksConfirmDelete,).toBe("m2",);
    expect(state.loadMusicLinks,).not.toHaveBeenCalled();

    state.activeChat = "chat-a";
    fetchHandler = () => Promise.reject(new Error("offline",),);
    await chatMusicLinks.deleteMusicLink!.call(state, "m2",);
    expect(state._musicLinksConfirmDelete,).toBe("m2",);
  });

  test("surfaces a localized error when deleteMusicLink fails", async () => {
    fetchHandler = () => Response.json({ error: "gone", }, { status: 404, },);
    const state = makeState({ _musicLinksConfirmDelete: "m2", },);
    await chatMusicLinks.deleteMusicLink!.call(state, "m2",);
    expect(state._musicLinkError,).toBe("Failed to delete music link",);
    expect(state._musicLinksConfirmDelete,).toBe("m2",);
  });
},);
