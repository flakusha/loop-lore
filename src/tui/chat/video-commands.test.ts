// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI video-job commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import type { ChatHost, ChatMessage, } from "./types";
import {
  cancelVideoJob,
  dispatchVideoCommand,
  getVideoJobStatus,
  resetLastJobId,
  retryVideoJob,
  setFetch,
  VIDEO_COMMANDS,
} from "./video-commands";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Shared payload the client returns. */
let payload: unknown;

/** Respond to every call with the shared payload. */
function stub(data: unknown,): void {
  payload = data;
  setFetch(<T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
  },);
}

/** Respond to every call with one HTTP failure. */
function stubFailure(): void {
  setFetch(<T,>(url: string,): Promise<FetchResult<T>> => Promise.resolve({ ok: false, error: new Error("boom",), },));
}

/** Minimal host capturing transcript lines and errors. */
function makeHost(): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  return {
    requestRender: noop,
    chatId: "chat-1",
    messages: [],
    isSending: false,
    sessionToken: undefined,
    sendTimeoutMs: 300_000,
    addMessage: (message: ChatMessage,) => shown.push(message.content,),
    setMessages: noop,
    scrollToBottom: noop,
    showTyping: noop,
    hideTyping: noop,
    showError: (message: string,) => errors.push(message,),
    shown,
    errors,
  };
}

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
  resetLastJobId();
},);

describe("video API wrappers", () => {
  it("pins the request shapes and URLs of the three routes", async () => {
    stub({ jobId: "j-1", status: "pending", },);
    await getVideoJobStatus("j 1", undefined,);
    await cancelVideoJob("j-1", undefined,);
    await retryVideoJob("j-1", undefined,);

    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/generation/video/status/j%201",
      "POST http://localhost:3000/api/v1/generation/jobs/j-1/cancel",
      "POST http://localhost:3000/api/v1/generation/jobs/j-1/retry",
    ],);

    expect(calls[0].options.auth,).toBeUndefined();
  });

  it("unwraps the { data } envelope and reports HTTP failures", async () => {
    stub({ data: { jobId: "j-1", status: "done", }, },);
    const ok = await getVideoJobStatus("j-1", "tok",);
    expect(ok,).toEqual({ ok: true, data: { jobId: "j-1", status: "done", }, },);
    expect(calls[0].options.auth,).toEqual({ sessionToken: "tok", },);

    stubFailure();
    const failed = await cancelVideoJob("j-1", "tok",);
    expect(failed,).toEqual({ ok: false, error: "boom", },);
  });
});

describe("dispatchVideoCommand", () => {
  it("renders status fields and remembers the last referenced job", async () => {
    const host = makeHost();
    stub({
      data: {
        jobId: "j-9",
        status: "done",
        asset: { id: "a-1", url: "/assets/a-1", filename: "clip.mp4", mimeType: "video/mp4", provider: "minimax", },
      },
    },);

    expect(await dispatchVideoCommand(host, "/video status j-9",),).toBe(true,);
    expect(host.errors,).toEqual([],);
    expect(host.shown,).toEqual([
      "Video job j-9: done\n  asset: a-1 (clip.mp4, video/mp4)\n  url: /assets/a-1",
    ],);

    // Bare status now re-polls the remembered job without an explicit id.
    calls.length = 0;
    expect(await dispatchVideoCommand(host, "/video status",),).toBe(true,);
    expect(calls.map((call,) => call.url),).toEqual([
      "http://localhost:3000/api/v1/generation/video/status/j-9",
    ],);
  });

  it("renders failed and pending variants, including defer info", async () => {
    const host = makeHost();
    stub({ data: { jobId: "j-1", status: "failed", error: "Video generation timed out", }, },);
    await dispatchVideoCommand(host, "/video status j-1",);
    expect(host.shown.at(-1,),).toBe("Video job j-1: failed\n  error: Video generation timed out",);

    stub({ data: { jobId: "j-1", status: "pending", deferred: true, scheduledFor: 0, }, },);
    await dispatchVideoCommand(host, "/video status j-1",);
    expect(host.shown.at(-1,),).toContain("Video job j-1: pending\n  deferred",);
  });

  it("requires an explicit id for cancel and retry", async () => {
    const host = makeHost();
    stub({ data: { jobId: "j-1", status: "cancelled", }, },);

    expect(await dispatchVideoCommand(host, "/video cancel",),).toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors[0],).toContain("/video cancel <jobId>",);

    expect(await dispatchVideoCommand(host, "/video retry",),).toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors[1],).toContain("/video retry <jobId>",);
  });

  it("reports bare status with no remembered job without calling the server", async () => {
    const host = makeHost();
    expect(await dispatchVideoCommand(host, "/video status",),).toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors[0],).toContain("No video job referenced yet",);
  });

  it("sends cancel and retry, and retry re-points the remembered job", async () => {
    const host = makeHost();
    stub({ data: { jobId: "j-1", status: "cancelled", }, },);
    expect(await dispatchVideoCommand(host, "/video cancel j-1",),).toBe(true,);
    expect(host.shown.at(-1,),).toBe("Video job j-1: cancelled",);

    stub({ data: { jobId: "j-2", status: "pending", retriedFrom: "j-1", }, },);
    expect(await dispatchVideoCommand(host, "/video retry j-1",),).toBe(true,);
    expect(host.shown.at(-1,),).toBe("Video job j-2: pending (retry of j-1)",);
    expect(calls.map((call,) => `${call.options.method} ${call.url}`),).toEqual([
      "POST http://localhost:3000/api/v1/generation/jobs/j-1/cancel",
      "POST http://localhost:3000/api/v1/generation/jobs/j-1/retry",
    ],);

    calls.length = 0;
    await dispatchVideoCommand(host, "/video status",);
    expect(calls[0].url,).toBe("http://localhost:3000/api/v1/generation/video/status/j-2",);
  });

  it("surfaces HTTP failures through showError", async () => {
    const host = makeHost();
    stubFailure();
    expect(await dispatchVideoCommand(host, "/video status missing",),).toBe(true,);
    expect(host.shown,).toEqual([],);
    expect(host.errors,).toEqual(["boom",],);
  });

  it("shows usage for unknown subcommands and ignores foreign commands", async () => {
    const host = makeHost();
    expect(await dispatchVideoCommand(host, "/video",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage: /video",);

    expect(await dispatchVideoCommand(host, "/video poke",),).toBe(true,);
    expect(host.errors[1],).toContain("Usage: /video",);

    stub({ data: {}, },);
    expect(await dispatchVideoCommand(host, "/chars",),).toBe(false,);
    expect(calls,).toEqual([],);
  });
});

describe("VIDEO_COMMANDS descriptor", () => {
  it("registers the video command for the completer", () => {
    expect(VIDEO_COMMANDS,).toEqual([{ name: "video", descriptionKey: "commands.video", },],);
  });
});
