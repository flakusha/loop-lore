// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Focused tests for `/image` option flags and generation control-plane reads. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  generateImage,
  getGenerationStatus,
  getOwnActiveCount,
  getQuotaState,
  getVideoJobStatus,
  parseImageGenFlags,
  setFetch,
} from "./api";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
},);

/** Minimal host for `generateImage`. */
function host(): ChatHost {
  return {
    chatId: "chat-1",
    sessionToken: "tok",
    sendTimeoutMs: 1000,
    messages: [] as ChatMessage[],
    isSending: false,
    requestRender: (): void => {},
    addMessage: (): void => {},
    setMessages: (): void => {},
    scrollToBottom: (): void => {},
    showTyping: (): void => {},
    hideTyping: (): void => {},
    showError: (): void => {},
  };
}

describe("parseImageGenFlags", () => {
  it("parses key/value, = and quoted flags into the Web option shape", () => {
    const parsed = parseImageGenFlags(
      'a red dragon --width 768 --height=512 --steps 20 --cfg 7.5 --seed 42 --n 2 --negative "blurry, text" --scheduler simple --format png',
    );

    expect(parsed.invalidFlags,).toEqual([],);
    expect(parsed.prompt,).toBe("a red dragon",);
    expect(parsed.options,).toEqual({
      width: 768,
      height: 512,
      steps: 20,
      cfgScale: 7.5,
      seed: 42,
      n: 2,
      negative_prompt: "blurry, text",
      scheduler: "simple",
      output_format: "png",
    },);
  });

  it("reports unknown flags and non-numeric numeric values instead of dropping them", () => {
    const parsed = parseImageGenFlags("a fox --width abc --bogus 1",);
    expect(parsed.prompt,).toBe("a fox",);
    expect(parsed.invalidFlags,).toEqual(["--width", "--bogus",],);
  });
});

describe("image generation and control-plane wrappers", () => {
  it("merges option fields into the POST /generation/image body", async () => {
    function fn<T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({
        ok: true,
        data: { data: [{ id: "a-1", filename: "dragon.png", },], } as T,
        status: 200,
        headers: new Headers(),
      },);
    }

    setFetch(fn,);
    const parsed = parseImageGenFlags("dragon --width 512 --height 512 --n 3",);
    const result = await generateImage(host(), parsed.prompt, parsed.options,);
    expect(result.ok,).toBe(true,);
    expect(calls[0]!.url,).toEndWith("/api/v1/generation/image",);
    expect(calls[0]!.options.body,).toEqual({
      prompt: "dragon",
      chatId: "chat-1",
      width: 512,
      height: 512,
      n: 3,
    },);
  });

  it("pins URLs of all four generation status/quota/active reads", async () => {
    function fn<T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> {
      calls.push({ url, options: options ?? {}, },);
      const payload = url.endsWith("/active/me",)
        ? { count: 2, }
        : url.endsWith("/quota-state",)
        ? { resources: [], isAdmin: false, }
        : url.includes("/video/status/",)
        ? { data: { jobId: "j-1", status: "pending", }, }
        : { isActive: true, attemptId: "a-1", lastSeq: 3, generation: null, };

      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    }

    setFetch(fn,);
    expect(await getOwnActiveCount("tok",),).toEqual({ ok: true, data: { count: 2, }, },);
    expect(await getQuotaState("tok",),).toEqual({ ok: true, data: { resources: [], isAdmin: false, }, },);
    expect((await getGenerationStatus("chat-1", "tok",)).ok,).toBe(true,);
    expect(await getVideoJobStatus("j-1", "tok",),).toEqual({
      ok: true,
      data: { jobId: "j-1", status: "pending", },
    },);

    expect(calls.map((call,) => call.url),).toEqual([
      "http://localhost:3000/api/v1/generation/active/me",
      "http://localhost:3000/api/v1/generation/quota-state",
      "http://localhost:3000/api/v1/generation/status/chat-1",
      "http://localhost:3000/api/v1/generation/video/status/j-1",
    ],);
  });
});
