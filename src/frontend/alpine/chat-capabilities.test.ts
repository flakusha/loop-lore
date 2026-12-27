// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { __resetChatCapabilitiesForTests, formatMaxUploadMb, getChatCapabilities, } from "./chat-capabilities";

import type { ApiFetchMock, } from "../tests/test-types";

// Serial: getChatCapabilities memoises a module-level promise — concurrent
// tests would race the cache.
const test = bunTest.serial;

// ── Mock ../htmx (must precede importing ./chat-capabilities usage) ──
let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: (async (url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      return handler(url, opts,);
    }) satisfies ApiFetchMock,
  }),);
}

beforeEach(() => {
  __resetChatCapabilitiesForTests();
  calls = [];
  handler = async () => Response.json({},);
},);

afterEach(() => {
  __resetChatCapabilitiesForTests();
},);

describeOrSkip("formatMaxUploadMb", () => {
  test("formats whole megabytes without a decimal", () => {
    expect(formatMaxUploadMb(10 * 1024 * 1024,),).toBe("10",);
    expect(formatMaxUploadMb(1024 * 1024,),).toBe("1",);
  });

  test("keeps one decimal for fractional megabytes", () => {
    expect(formatMaxUploadMb(7.5 * 1024 * 1024,),).toBe("7.5",);
  });

  test("rounds to one decimal place", () => {
    expect(formatMaxUploadMb(1.24 * 1024 * 1024,),).toBe("1.2",);
  });
},);

describeOrSkip("getChatCapabilities", () => {
  test("fetches once and caches the served limits", async () => {
    handler = async () => Response.json({ maxUploadBytes: 10 * 1024 * 1024, maxAttachmentsPerMessage: 5, },);
    const first = await getChatCapabilities();
    const second = await getChatCapabilities();
    expect(first,).toEqual({ maxUploadBytes: 10 * 1024 * 1024, maxAttachmentsPerMessage: 5, },);
    expect(second,).toBe(first,);
    expect(calls.length,).toBe(1,);
    expect(calls[0]?.url,).toBe("/api/v1/capabilities",);
  });

  test("falls back to null on a malformed body (no new failure mode)", async () => {
    handler = async () => Response.json({ maxUploadBytes: "big", },);
    expect(await getChatCapabilities(),).toBeNull();
  });

  test("falls back to null when the endpoint fails", async () => {
    handler = async () => new Response("nope", { status: 404, },);
    expect(await getChatCapabilities(),).toBeNull();
  });

  test("refetches after the test seam drops the cache", async () => {
    handler = async () => Response.json({ maxUploadBytes: 1024, maxAttachmentsPerMessage: 1, },);
    await getChatCapabilities();
    __resetChatCapabilitiesForTests();
    handler = async () => Response.json({ maxUploadBytes: 2048, maxAttachmentsPerMessage: 2, },);
    expect(await getChatCapabilities(),).toEqual({ maxUploadBytes: 2048, maxAttachmentsPerMessage: 2, },);
    expect(calls.length,).toBe(2,);
  });
},);
