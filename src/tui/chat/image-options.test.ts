// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Focused tests for the validated TUI `/image` option parser. */
import { afterEach, describe, expect, it, } from "bun:test";
import type { ImageGenOptions, } from "../../frontend/alpine/image-gen-options";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { generateImage, setFetch, } from "./api";
import { parseImageOptions, } from "./image-options";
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

describe("parseImageOptions", () => {
  it("parses every option into its route payload field", () => {
    const parsed = parseImageOptions(
      "a castle --size 1024x768 --steps 30 --cfg 7.5 --sampler euler --seed 42 --init-image asset-9 --format png",
    );

    expect(parsed.invalidFlags,).toEqual([],);
    expect(parsed.prompt,).toBe("a castle",);
    expect(parsed.options,).toEqual({
      size: "1024x768",
      steps: 30,
      cfgScale: 7.5,
      sampler_name: "euler",
      seed: 42,
      init_image: "asset-9",
      output_format: "png",
    },);
  });

  it("carries init_image and numeric options into the request body", async () => {
    function fn<T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({
        ok: true,
        data: { data: [{ id: "a-1", filename: "img.png", },], } as T,
        status: 200,
        headers: new Headers(),
      },);
    }

    setFetch(fn,);
    const parsed = parseImageOptions(
      "dragon --width 512 --height 512 --steps 20 --seed 7 --init-image asset-9",
    );

    expect(parsed.invalidFlags,).toEqual([],);
    const result = await generateImage(host(), parsed.prompt, parsed.options,);
    expect(result.ok,).toBe(true,);
    expect(calls[0]!.options.body,).toEqual({
      prompt: "dragon",
      chatId: "chat-1",
      width: 512,
      height: 512,
      steps: 20,
      seed: 7,
      init_image: "asset-9",
    },);
  });

  it("rejects dimensions that are not multiples of 32 before any request", () => {
    const parsed = parseImageOptions("fox --width 100 --size 512x100",);
    expect(parsed.invalidFlags,).toHaveLength(2,);
    expect(parsed.invalidFlags[0],).toContain("--width 100",);
    expect(parsed.invalidFlags[1],).toContain("--size 512x100",);
    expect(parsed.options.width,).toBeUndefined();
    expect(parsed.options.size,).toBeUndefined();
    // Rejected options never reach a request: with no other fields set the
    // assembled body would be prompt + chatId only.
    const options: Partial<ImageGenOptions> = parsed.options;
    expect(Object.keys(options,),).toHaveLength(0,);
  });

  it("rejects out-of-range numeric values before any request", () => {
    const parsed = parseImageOptions("fox --steps 0 --n 5 --cfg -1 --seed 1.5",);
    expect(parsed.invalidFlags,).toHaveLength(4,);
    expect(parsed.invalidFlags,).toEqual([
      expect.stringContaining("--steps 0",),
      expect.stringContaining("--cfg -1",),
      expect.stringContaining("--seed 1.5",),
      expect.stringContaining("--n 5",),
    ],);

    expect(parsed.options,).toEqual({},);
  });

  it("rejects unknown flags and an empty --init-image", () => {
    const parsed = parseImageOptions('fox --bogus 1 --init-image ""',);
    expect(parsed.invalidFlags,).toContain("--bogus",);
    expect(parsed.invalidFlags.some((f,) => f.includes("--init-image",)),).toBe(true,);
    expect(parsed.options,).toEqual({},);
  });
});
