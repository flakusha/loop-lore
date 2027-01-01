// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { call, listRows, qs, setFetch, } from "./content-api-call";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
},);

function stub(body: unknown, init?: { status?: number; ok?: boolean },): void {
  setFetch(async <T,>(url: string | URL | Request, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url: String(url,), options: options ?? {}, },);
    return {
      ok: (init?.ok ?? true) as true,
      status: init?.status ?? 200,
      data: body as T,
      error: new Error("unused",),
    } as unknown as FetchResult<T>;
  },);
}

describe("qs", () => {
  it("omits empty values", () => {
    expect(qs(undefined, "q",),).toBe("",);
    expect(qs("", "q",),).toBe("",);
  });

  it("encodes present values", () => {
    expect(qs("a b", "q",),).toBe("&q=a%20b",);
  });
});

describe("call", () => {
  it("prefixes /api/v1 and unwraps a data envelope", async () => {
    stub({ data: { id: "d1", }, },);
    const result = await call<{ id: string }>("/rag/documents/d1", "tok",);
    expect(result,).toEqual({ ok: true, data: { id: "d1", }, },);
    expect(calls[0]?.url,).toContain("/api/v1/rag/documents/d1",);
    expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("keeps non-envelope payloads whole", async () => {
    stub({ chats: 3, },);
    const result = await call<unknown>("/analytics/overview", undefined,);
    expect(result,).toEqual({ ok: true, data: { chats: 3, }, },);
  });

  it("maps 401 to the session-expired error", async () => {
    stub({ error: "expired", }, { status: 401, ok: false, },);
    const result = await call("/x", "tok",);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toBe("Session expired — sign in again",); }
  });
});

describe("listRows", () => {
  it("extracts the rows key from an envelope", async () => {
    stub({ tags: [{ tag: "cozy", },], },);
    const result = await listRows("/assets/a1/tags", "tok", "tags",);
    expect(result,).toEqual({ ok: true, data: [{ tag: "cozy", },], },);
  });

  it("falls back to a bare array payload", async () => {
    stub([{ id: "r1", },],);
    const result = await listRows("/admin/asset-reviews", undefined, "reviews",);
    expect(result,).toEqual({ ok: true, data: [{ id: "r1", },], },);
  });
});
