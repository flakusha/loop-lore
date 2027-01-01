// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import {
  openHarnessStream,
  setHarnessFetch,
} from "./harness-client";
import {
  HARNESS_STREAM_DEFAULT_TIMEOUT_MS,
  harnessStream,
} from "./harness-stream";

const originalFetch = fetch;

afterEach(() => {
  setHarnessFetch(originalFetch,);
},);

describe("harness stream client exports", () => {
  test("openHarnessStream forwards the SSE headers and abort signal", async () => {
    const controller = new AbortController();
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    setHarnessFetch(
      (async (url: string | URL | Request, init?: RequestInit,) => {
        seenUrl = String(url,);
        seenInit = init;
        return new Response('data: {"type":"ping"}\n\n', { status: 200, },);
      }) as typeof fetch,
    );

    const result = await openHarnessStream("/api/v1/harness/stream?limit=1", {
      apiBase: "http://127.0.0.1:4123",
      token: "test-token",
      signal: controller.signal,
    },);

    expect(result.ok,).toBe(true,);
    if (result.ok) {
      expect(await result.response.text(),).toContain("ping",);
    }

    expect(seenUrl,).toBe("http://127.0.0.1:4123/api/v1/harness/stream?limit=1",);
    expect(seenInit?.method,).toBe("GET",);
    expect((seenInit?.headers as Record<string, string>)["Accept"],).toBe("text/event-stream",);
    expect(seenInit?.signal,).toBe(controller.signal,);
  });

  test("openHarnessStream surfaces non-2xx and transport errors", async () => {
    setHarnessFetch((async () => new Response("stream unavailable", { status: 503, },)) as unknown as typeof fetch,);
    const denied = await openHarnessStream("/api/v1/harness/stream", { token: "t", },);
    expect(denied,).toEqual({ ok: false, error: "HTTP 503", status: 503, },);

    setHarnessFetch(
      (async () => {
        throw new Error("socket closed",);
      }) as unknown as typeof fetch,
    );

    const failed = await openHarnessStream("/api/v1/harness/stream", { token: "t", },);
    expect(failed,).toEqual({ ok: false, error: "socket closed", },);
  });

  test("harnessStream uses the exported default timeout constant", async () => {
    expect(HARNESS_STREAM_DEFAULT_TIMEOUT_MS,).toBe(30_000,);
    let seenSignal: AbortSignal | undefined;
    setHarnessFetch(
      (async (_url: string | URL | Request, init?: RequestInit,) => {
        seenSignal = init?.signal ?? undefined;
        return new Response('event: done\ndata: {"ok":true}\n\n', { status: 200, },);
      }) as typeof fetch,
    );

    const result = await harnessStream({ token: "t", maxFrames: 1, },);
    expect(result.ok,).toBe(true,);
    if (result.ok) {
      expect(result.data.frames,).toBe(1,);
    }

    expect(seenSignal ?? undefined,).toBeInstanceOf(AbortSignal,);
  });
});
