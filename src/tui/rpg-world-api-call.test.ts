// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { call, listRows, qs, setFetch, } from "./rpg-world-api-call";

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
      error: Object.assign(new Error("unused",), { body, },),
    } as unknown as FetchResult<T>;
  },);
}

describe("qs", () => {
  it("omits undefined and empty values", () => {
    expect(qs(undefined, "limit",),).toBe("",);
    expect(qs("", "limit",),).toBe("",);
  });

  it("encodes present values", () => {
    expect(qs(3, "limit",),).toBe("&limit=3",);
    expect(qs("a b", "q",),).toBe("&q=a%20b",);
  });
});

describe("call", () => {
  it("prefixes /api/v1 and unwraps a data envelope", async () => {
    stub({ data: { world_id: "w1", }, },);
    const result = await call<{ world_id?: string | null }>("/chats/c1", "tok",);
    expect(result,).toEqual({ ok: true, data: { world_id: "w1", }, },);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1",);
    expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("maps 401 to the session-expired error", async () => {
    stub({ error: "expired", }, { status: 401, ok: false, },);
    const result = await call("/x", "tok",);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toBe("Session expired — sign in again",); }
  });

  it("prefers a trusted server error string and strips markup", async () => {
    stub({ error: "<b>boom</b>", }, { status: 500, ok: false, },);
    const result = await call("/x", undefined,);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toBe("boom",); }
  });
});

describe("listRows", () => {
  it("extracts the rows key from an envelope", async () => {
    stub({ recipes: [{ id: "r1", },], },);
    const result = await listRows("/worlds/w/recipes", undefined, "recipes",);
    expect(result,).toEqual({ ok: true, data: [{ id: "r1", },], },);
  });

  it("falls back to a bare array payload", async () => {
    stub([{ id: "r2", },],);
    const result = await listRows("/worlds/w/recipes", undefined, "recipes",);
    expect(result,).toEqual({ ok: true, data: [{ id: "r2", },], },);
  });

  it("returns empty rows for an unexpected payload shape", async () => {
    stub({ other: 1, },);
    const result = await listRows("/worlds/w/recipes", undefined, "recipes",);
    expect(result,).toEqual({ ok: true, data: [], },);
  });
});
