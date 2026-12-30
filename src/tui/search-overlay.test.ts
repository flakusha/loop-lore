// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Focused tests for the cross-surface search overlay and hit flattening. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { setFetch, } from "./chat/api";
import {
  flattenSearchHits,
  SEARCH_DSL_HINT,
  type SearchHit,
  SearchOverlay,
} from "./search-overlay";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
},);

describe("flattenSearchHits", () => {
  it("flattens all four groups in fan-out order", () => {
    const hits = flattenSearchHits({
      chats: [{ chatId: "c-1", chatName: "Tavern", characterName: "Innkeeper", },],
      messages: [{ messageId: "m-1", chatId: "c-1", snippet: "hello   world", chatName: "Tavern", },],
      assets: [{ assetId: "a-1", filename: "portrait.png", },],
      characters: [{ characterId: "k-1", name: "Hero", },],
      notices: [{ code: "unknown-field", field: "bogus", },],
    },);

    expect(hits.map((hit,) => hit.surface),).toEqual(["chat", "message", "asset", "character",],);
    expect(hits[1]!.title,).toBe("hello world",);
    expect(hits[1]!.chatId,).toBe("c-1",);
    expect(hits[0]!.chatId,).toBe("c-1",);
    expect(hits[2]!.assetId,).toBe("a-1",);
    expect(hits[3]!.characterId,).toBe("k-1",);
  });

  it("derives its DSL hint from the canonical field registry", () => {
    expect(SEARCH_DSL_HINT,).toContain("type",);
    expect(SEARCH_DSL_HINT.length,).toBeGreaterThan(0,);
  });
});

describe("SearchOverlay", () => {
  it("submits typed queries and opens the selected hit", async () => {
    const opened: SearchHit[] = [];
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      const payload = {
        chats: [{ chatId: "c-1", chatName: "Tavern", },],
        messages: [{ messageId: "m-1", chatId: "c-1", snippet: "dragon", },],
      };

      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    const overlay = new SearchOverlay({
      sessionToken: "tok",
      onOpenHit: (hit,) => opened.push(hit,),
    },);

    overlay.show();
    expect(overlay.isEditing(),).toBe(true,);
    for (const ch of "drag") { overlay.handleInput(ch,); }
    expect(overlay.query,).toBe("drag",);
    await overlay.search();

    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toEndWith("/api/v1/search?q=drag&limit=20",);
    expect(overlay.hits.length,).toBe(2,);
    expect(overlay.status,).toContain("2 result(s)",);

    overlay.handleInput("\x1b[B",);
    overlay.handleInput("o",);
    expect(opened.length,).toBe(1,);
    expect(opened[0]!.messageId,).toBe("m-1",);
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
    expect(overlay.isEditing(),).toBe(false,);
  });

  it("reports an HTTP failure without dropping the overlay", async () => {
    const fn = <T,>(): Promise<FetchResult<T>> =>
      Promise.resolve({ ok: false, status: 401, error: new Error("unauthorized",), headers: new Headers(), },);

    setFetch(fn,);
    const overlay = new SearchOverlay({ sessionToken: undefined, },);
    overlay.show();
    overlay.query = "x";
    await overlay.search();
    expect(overlay.status,).toContain("HTTP 401",);
    expect(overlay.hits,).toEqual([],);
    expect(overlay.isVisible(),).toBe(true,);
  });

  const flush = (): Promise<void> => {
    const { promise, resolve, } = Promise.withResolvers<void>();
    setImmediate(resolve,);
    return promise;
  };

  it("shows DSL counts/hasMore and loads the next offsets without duplicates", async () => {
    let page = 0;
    const first = {
      query: "dragon",
      chats: [{ chatId: "c-1", chatName: "Chat 1", },],
      messages: Array.from({ length: 20, }, (_, index,) => ({
        messageId: `m-${index}`,
        chatId: "c-1",
        snippet: `hit-${index}`,
      }),),
      assets: [],
      characters: [],
      counts: { chats: 2, messages: 23, assets: 0, characters: 0, },
      hasMore: { chats: true, messages: true, assets: false, characters: false, },
    };

    const second = {
      query: "dragon",
      chats: [{ chatId: "c-2", chatName: "Chat 2", },],
      messages: [
        { messageId: "m-19", chatId: "c-1", snippet: "hit-19", },
        { messageId: "m-20", chatId: "c-1", snippet: "hit-20", },
        { messageId: "m-21", chatId: "c-1", snippet: "hit-21", },
        { messageId: "m-22", chatId: "c-1", snippet: "hit-22", },
      ],
      assets: [],
      characters: [],
      counts: { chats: 2, messages: 23, assets: 0, characters: 0, },
      hasMore: { chats: false, messages: false, assets: false, characters: false, },
    };

    const fn = <T,>(url: string,): Promise<FetchResult<T>> => {
      calls.push({ url, options: {}, },);
      const payload = page === 0 ? first : second;
      page += 1;
      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    const overlay = new SearchOverlay({ sessionToken: "tok", },);
    overlay.show();
    overlay.query = "dragon";
    await overlay.search();
    expect(calls[0]!.url,).toEndWith("/api/v1/search?q=dragon&limit=20",);
    expect(overlay.hits.length,).toBe(21,);
    expect(overlay.status,).toContain("chats 2",);
    expect(overlay.status,).toContain("messages 23",);
    expect(overlay.status,).toContain("+ more",);

    overlay.handleInput("\x1b[6~",); // PageDown
    await flush();
    expect(calls.length,).toBe(2,);
    expect(calls[1]!.url,).toContain("q=dragon&limit=20",);
    expect(calls[1]!.url,).toContain("offsetChats=1",);
    expect(calls[1]!.url,).toContain("offsetMessages=20",);
    expect(calls[1]!.url,).toContain("offsetAssets=0",);
    expect(calls[1]!.url,).toContain("offsetCharacters=0",);
    expect(overlay.hits.length,).toBe(25,);
    expect(overlay.hits.filter((hit,) => hit.messageId === "m-19").length,).toBe(1,);
    expect(overlay.status,).toContain("25 result(s)",);
    expect(overlay.status,).not.toContain("+ more",);
  });

  it("keeps the selected hit visible in a 60-hit result list", async () => {
    const payload = {
      chats: Array.from({ length: 60, }, (_, index,) => ({
        chatId: `c-${index}`,
        chatName: `chat-${index}`,
      }),),
    };

    const fn = <T,>(): Promise<FetchResult<T>> =>
      Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);

    setFetch(fn,);
    const overlay = new SearchOverlay({ sessionToken: "tok", },);
    overlay.show();
    overlay.query = "chat";
    await overlay.search();
    for (let index = 0; index < 45; index += 1) { overlay.handleInput("\x1b[B",); }
    expect(overlay.selected,).toBe(45,);
    const rendered = overlay.render(120,).join("\n",);
    expect(rendered,).toContain(">46. [chat] chat-45",);
    expect(rendered,).not.toContain("chat-0 ",);
  });

  it("edits the query at the cursor with arrows, Home/End, Ctrl+U and Delete", () => {
    const overlay = new SearchOverlay({ sessionToken: "tok", },);
    overlay.show();
    for (const ch of "hel") { overlay.handleInput(ch,); }
    overlay.handleInput("\x1b[D",);
    overlay.handleInput("\x1b[D",);
    overlay.handleInput("E",);
    expect(overlay.query,).toBe("hEel",);
    overlay.handleInput("\x1b[H",);
    overlay.handleInput(">",);
    expect(overlay.query,).toBe(">hEel",);
    overlay.handleInput("\x1b[F",);
    overlay.handleInput("!",);
    expect(overlay.query,).toBe(">hEel!",);
    overlay.handleInput("\x7f",);
    expect(overlay.query,).toBe(">hEel",);
    overlay.handleInput("\x1b[H",);
    overlay.handleInput("\x1b[3~",);
    expect(overlay.query,).toBe("hEel",);
    overlay.handleInput("\x1b[F",);
    overlay.handleInput("\x15",);
    expect(overlay.query,).toBe("",);
    overlay.query = "x".repeat(500,);
    overlay.cursor = 500;
    overlay.handleInput("y",);
    expect(overlay.query.length,).toBe(500,);
  });

  it("stays on a single request and hides pagination in plain mode", async () => {
    const fn = <T,>(url: string,): Promise<FetchResult<T>> => {
      calls.push({ url, options: {}, },);
      const payload = {
        chats: [{ chatId: "c-1", chatName: "Tavern", },],
        messages: [{ messageId: "m-1", chatId: "c-1", snippet: "dragon", },],
      };

      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    const overlay = new SearchOverlay({ sessionToken: "tok", },);
    overlay.show();
    overlay.query = "dragon";
    await overlay.search();
    expect(calls[0]!.url,).toEndWith("/api/v1/search?q=dragon&limit=20",);
    expect(overlay.status,).toBe("2 result(s)",);
    overlay.handleInput("\x1b[6~",);
    await flush();
    expect(calls.length,).toBe(1,);
    expect(overlay.status,).toBe("2 result(s)",);
  });
});
