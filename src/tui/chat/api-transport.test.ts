// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { API_BASE, fetchJson, setApiBase, setFetch, } from "./api-transport";

const originalBase = API_BASE;

afterEach(() => {
  setApiBase(originalBase,);
  setFetch(safeFetch,);
},);

describe("API_BASE", () => {
  it("repoints the live binding for every importer", () => {
    expect(API_BASE,).toBe(originalBase,);
    setApiBase("http://127.0.0.1:9999",);
    expect(API_BASE,).toBe("http://127.0.0.1:9999",);
  });
});

describe("fetchJson", () => {
  it("delegates to the client installed by setFetch", async () => {
    const seen: string[] = [];
    setFetch(async <T,>(url: string | URL | Request, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      seen.push(`${String(url,)}|${options?.method ?? "GET"}`,);
      return { ok: true, status: 200, headers: new Headers(), data: { ping: true, } as T, } as FetchResult<T>;
    },);

    const result = await fetchJson<{ ping: boolean }>("http://example.test/x", { method: "POST", },);
    expect(result.ok,).toBe(true,);
    if (result.ok) { expect(result.data,).toEqual({ ping: true, },); }
    expect(seen,).toEqual(["http://example.test/x|POST",],);
  });
});
