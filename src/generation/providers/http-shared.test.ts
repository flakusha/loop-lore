// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the shared provider HTTP plumbing: the error-mapper factory and
 * the abort-signal combiner. Pure in-memory — fake Responses, no network,
 * no timers, no shared state.
 */
import { describe, expect, test, } from "bun:test";
import { combineAbortSignals, makeHandleErrorResponse, } from "./http-shared";

const json = (body: unknown,): Response =>
  new Response(JSON.stringify(body,), {
    status: 200,
    headers: [],
  },);

const failing = (status: number, body: unknown, headers: Record<string, string> = {},): Response =>
  new Response(typeof body === "string" ? body : JSON.stringify(body,), {
    status,
    headers,
  },);

const readDeepL = (body: unknown,): string | undefined => (body as { message?: string }).message;

const readAnthropic = (body: unknown,): string | undefined => (body as { error?: { message?: string } }).error?.message;

const mapDeepL = makeHandleErrorResponse({
  label: "DeepL",
  readMessage: readDeepL,
  clientStatuses: [401, 403, 456,],
},);

const mapAnthropic = makeHandleErrorResponse({ label: "Anthropic", readMessage: readAnthropic, },);

describe("makeHandleErrorResponse", () => {
  test("uses the fallback label message when the reader returns undefined", async () => {
    await expect(mapAnthropic(failing(400, { other: 1, },),),).rejects.toThrow(
      "Anthropic request failed (400)",
    );
  });

  test("keeps the fallback message when the reader returns an empty string", async () => {
    const empty = makeHandleErrorResponse({
      label: "DeepL",
      readMessage: (body,) => (body as { message?: string }).message === "" ? "" : undefined,
    },);

    await expect(empty(failing(400, { message: "", },),),).rejects.toThrow(
      "DeepL request failed (400)",
    );
  });

  test("adopts the reader message when present", async () => {
    await expect(mapDeepL(failing(400, { message: "quota gone", },),),).rejects.toThrow("quota gone",);
  });

  test("falls back on a non-JSON body", async () => {
    await expect(mapDeepL(failing(400, "<html>oops</html>",),),).rejects.toThrow(
      "DeepL request failed (400)",
    );
  });

  test("clientStatuses hit maps to a non-retryable ProviderError (456 deepl-style)", async () => {
    const error = mapDeepL(failing(456, { message: "quota", },),);
    expect(error,).toBeInstanceOf(Promise,);
    await expect(error,).rejects.toMatchObject({ statusCode: 456, retryable: false, },);
  });

  test("429 without a positive retry-after maps to retryable without a delay", async () => {
    await expect(mapDeepL(failing(429, { message: "slow down", },),),).rejects.toMatchObject({
      statusCode: 429,
      retryable: true,
      retryAfter: undefined,
    },);
  });

  test("429 with a positive retry-after carries the delay", async () => {
    await expect(
      mapDeepL(failing(429, { message: "slow down", }, { "retry-after": "7", },),),
    ).rejects.toMatchObject({ statusCode: 429, retryable: true, retryAfter: 7, },);
  });

  test("5xx maps to retryable", async () => {
    await expect(mapAnthropic(failing(503, { error: { message: "down", }, },),),).rejects.toMatchObject({
      statusCode: 503,
      retryable: true,
    },);
  });

  test("any other status maps to non-retryable", async () => {
    await expect(mapAnthropic(failing(418, {},),),).rejects.toMatchObject({
      statusCode: 418,
      retryable: false,
    },);
  });

  test("auth statuses default to non-retryable", async () => {
    await expect(mapAnthropic(failing(403, {},),),).rejects.toMatchObject({
      statusCode: 403,
      retryable: false,
    },);
  });
});

describe("combineAbortSignals", () => {
  test("no signals yields undefined", () => {
    expect(combineAbortSignals(undefined, undefined,),).toBeUndefined();
  });

  test("an already-aborted input aborts the combined signal with the same reason", () => {
    const source = new AbortController();
    const reason = new Error("already gone",);
    source.abort(reason,);
    const combined = combineAbortSignals(undefined, source.signal,);
    expect(combined?.aborted,).toBe(true,);
    expect(combined?.reason,).toBe(reason,);
  });

  test("a later abort propagates to the combined signal with that reason", () => {
    const a = new AbortController();
    const b = new AbortController();
    const combined = combineAbortSignals(a.signal, b.signal,);
    const reason = new Error("late",);
    expect(combined?.aborted,).toBe(false,);
    b.abort(reason,);
    expect(combined?.aborted,).toBe(true,);
    expect(combined?.reason,).toBe(reason,);
  });
});
