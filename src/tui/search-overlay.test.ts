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
});
