// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Argument candidate resolution for settled slash commands. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { filterArgCandidates, loadArgCandidates, } from "./arg-candidates";
import { setFetch as setRagFetch, } from "./rag-config-commands";

/** URLs requested through the injected RAG client. */
const calls: string[] = [];

afterEach(() => {
  calls.length = 0;
  setRagFetch(safeFetch,);
},);

describe("loadArgCandidates", () => {
  it("returns null for commands without argument completion", async () => {
    const host = { chatId: "c1", sessionToken: "tok", } as Parameters<typeof loadArgCandidates>[0];
    expect(await loadArgCandidates(host, "assets",),).toBeNull();
  });

  it("returns no asset candidates when the chat is unset", async () => {
    const host = { chatId: null, sessionToken: "tok", } as Parameters<typeof loadArgCandidates>[0];
    expect(await loadArgCandidates(host, "asset-delete",),).toEqual([],);
  });

  it("returns rag document candidates for the current chat", async () => {
    setRagFetch(<T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push(url,);
      const data = [
        { id: "doc-1", title: "Notes", },
        { id: "doc-2", sourceKind: "transcript", },
      ];

      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },);

    const host = { chatId: "c1", sessionToken: "tok", } as Parameters<typeof loadArgCandidates>[0];
    expect(await loadArgCandidates(host, "rag-reindex",),).toEqual([
      { value: "doc-1", label: "doc-1 Notes", },
      { value: "doc-2", label: "doc-2 transcript", },
    ],);

    expect(calls,).toEqual([
      "http://localhost:3000/api/v1/rag/documents?chatId=c1&page=1&pageSize=20",
    ],);
  });

  it("returns no rag candidates when the chat is unset", async () => {
    setRagFetch(<T,>(url: string,): Promise<FetchResult<T>> => {
      calls.push(url,);
      return Promise.resolve({ ok: true, data: [] as T, status: 200, headers: new Headers(), },);
    },);

    const host = { chatId: null, sessionToken: "tok", } as Parameters<typeof loadArgCandidates>[0];
    expect(await loadArgCandidates(host, "rag-reindex",),).toEqual([],);
    expect(calls,).toEqual([],);
  });
});

describe("filterArgCandidates", () => {
  it("filters by value or label substring", () => {
    const rows = [{ value: "a1", label: "hero.png", },];
    expect(filterArgCandidates(rows, "HERO",),).toEqual(rows,);
    expect(filterArgCandidates(rows, "a1",),).toEqual(rows,);
    expect(filterArgCandidates(rows, "",),).toHaveLength(1,);
  });
});
