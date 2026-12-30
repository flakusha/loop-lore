// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { clampInt, fetchFailure, httpError, MAX_DOWNLOAD_BYTES, readCapped, TIMEOUT_MS, } from "./http";

describe("clampInt", () => {
  test("falls back for undefined and non-finite values", () => {
    expect(clampInt(undefined, 24, 1, 48,),).toBe(24,);
    expect(clampInt(Number.NaN, 24, 1, 48,),).toBe(24,);
  });

  test("floors and clamps into range", () => {
    expect(clampInt(7.9, 24, 1, 48,),).toBe(7,);
    expect(clampInt(0, 24, 1, 48,),).toBe(1,);
    expect(clampInt(500, 24, 1, 48,),).toBe(48,);
  });
});

describe("httpError", () => {
  test("carries status and parses delta-seconds Retry-After", () => {
    const err = httpError("boom", 429, new Headers({ "retry-after": "2", },),);
    expect(err.message,).toBe("boom",);
    expect(err.status,).toBe(429,);
    expect(err.retryAfterMs,).toBe(2000,);
  });

  test("omits status and retryAfterMs when absent", () => {
    const err = httpError("boom", undefined, undefined,);
    expect(err.status,).toBeUndefined();
    expect(err.retryAfterMs,).toBeUndefined();
  });
});

describe("readCapped", () => {
  test("returns body bytes under the cap", async () => {
    const res = new Response(new Uint8Array([1, 2, 3,],),);
    const bytes = await readCapped(res, "example.test", "Card", 16,);
    expect([...bytes,],).toEqual([1, 2, 3,],);
  });

  test("rejects a declared content-length over the cap", async () => {
    const res = new Response(new Uint8Array([1,],), { headers: { "content-length": "99", }, },);
    await expect(readCapped(res, "example.test", "Card", 16,),).rejects.toThrow("exceeds 16 bytes",);
  });

  test("rejects a streamed body over the cap", async () => {
    const res = new Response(new Uint8Array([1, 2, 3, 4, 5,],),);
    await expect(readCapped(res, "example.test", "Card", 4,),).rejects.toThrow("exceeds 4 bytes",);
  });
});

describe("shared constants", () => {
  test("timeout and download cap are the house values", () => {
    expect(TIMEOUT_MS,).toBe(15_000,);
    expect(MAX_DOWNLOAD_BYTES,).toBe(16 * 1024 * 1024,);
  });
});

describe("fetchFailure", () => {
  test("returns original error when no status", () => {
    const err = new Error("net",);
    expect(fetchFailure({ error: err, },),).toBe(err,);
  });

  test("wraps http status and retry-after", () => {
    const err = fetchFailure({
      error: new Error("boom",),
      status: 429,
      headers: new Headers({ "retry-after": "1", },),
    },);

    expect(err.message,).toBe("boom",);
    expect((err as Error & { status?: number; retryAfterMs?: number }).status,).toBe(429,);
    expect((err as Error & { status?: number; retryAfterMs?: number }).retryAfterMs,).toBe(1000,);
  });
});
