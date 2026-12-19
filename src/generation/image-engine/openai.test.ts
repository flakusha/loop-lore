// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for generation/image-engine/openai.ts — the OpenAI-compatible
 * images backend. Global fetch is stubbed; no network is touched.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import type { ImageProviderConfig, } from "../../config/schema";
import { createLogger, } from "../../logger";
import { generateOpenAI, } from "./openai";

// Warn paths in the fetch stack call getLogger(), which throws when the
// root logger is uninitialized — mirror the repo-wide test convention.
createLogger({ level: "error", },);

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
},);

const CONFIG = {
  name: "test-openai",
  label: "Test OpenAI Images",
  baseUrl: "http://127.0.0.1:9",
  apiFamily: "openai",
  defaults: {
    width: 256,
    height: 256,
    steps: 4,
    cfgScale: 7,
    sampler: "euler",
  },
  timeout: 500,
  generationTimeout: 500,
} satisfies ImageProviderConfig;

const B64 = Buffer.from("fake-png-bytes",).toString("base64",);

/** Swap global fetch for a canned JSON response (test seam). */
function stubFetchJson(payload: unknown,): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(payload,), {
      status: 200,
      headers: { "Content-Type": "application/json", },
    },)) as unknown as typeof fetch;
}

describe("generateOpenAI", () => {
  it("returns a 502 failure when the endpoint is unreachable", async () => {
    const outcome = await generateOpenAI(CONFIG, {
      prompt: "a castle",
      n: 1,
      outputFormat: "png",
    },);

    expect(outcome.ok,).toBe(false,);
    if (!outcome.ok) {
      expect(outcome.status,).toBe(502,);
      expect(outcome.error,).toContain("Image generation failed",);
    }
  });

  it("returns a 502 failure when the response has no data array", async () => {
    stubFetchJson({},);
    const outcome = await generateOpenAI(CONFIG, {
      prompt: "a castle",
      n: 1,
      outputFormat: "png",
    },);

    expect(outcome.ok,).toBe(false,);
    if (!outcome.ok) {
      expect(outcome.status,).toBe(502,);
      expect(outcome.error,).toContain("expected data array",);
    }
  });

  it("decodes base64 images and reports image/png for the default format", async () => {
    stubFetchJson({ data: [{ b64_json: B64, },], },);
    const outcome = await generateOpenAI(CONFIG, {
      prompt: "a castle",
      n: 1,
      outputFormat: "png",
    },);

    expect(outcome.ok,).toBe(true,);
    if (outcome.ok) {
      expect(outcome.mimeType,).toBe("image/png",);
      expect(outcome.images,).toHaveLength(1,);
      expect(outcome.images[0]?.toString("utf8",),).toBe("fake-png-bytes",);
    }
  });

  it("reports image/jpeg when jpeg output is requested", async () => {
    stubFetchJson({ data: [{ b64_json: B64, }, { b64_json: B64, },], },);
    const outcome = await generateOpenAI(CONFIG, {
      prompt: "a castle",
      n: 2,
      outputFormat: "jpeg",
    },);

    expect(outcome.ok,).toBe(true,);
    if (outcome.ok) {
      expect(outcome.mimeType,).toBe("image/jpeg",);
      expect(outcome.images,).toHaveLength(2,);
    }
  });

  it("sends the negative prompt when provided", async () => {
    let captured: { url: string; body: string } | undefined;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit,) => {
      captured = {
        url: String(url,),
        body: typeof init?.body === "string" ? init.body : "",
      };

      return new Response(JSON.stringify({ data: [], },), { status: 200, },);
    }) as typeof fetch;

    await generateOpenAI(CONFIG, {
      prompt: "a castle",
      n: 1,
      outputFormat: "png",
      negativePrompt: "blurry",
    },);

    expect(captured?.url,).toBe("http://127.0.0.1:9/v1/images/generations",);
    const parsed = JSON.parse(captured?.body ?? "{}",) as Record<string, unknown>;
    expect(parsed.prompt,).toBe("a castle",);
    expect(parsed.negative_prompt,).toBe("blurry",);
    expect(parsed.output_format,).toBe("png",);
  });

  it("falls back to png when the output format is not supported", async () => {
    let captured: string | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit,) => {
      captured = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify({ data: [], },), { status: 200, },);
    }) as typeof fetch;

    await generateOpenAI(CONFIG, { prompt: "a castle", n: 1, outputFormat: "tiff", },);

    const parsed = JSON.parse(captured ?? "{}",) as Record<string, unknown>;
    expect(parsed.output_format,).toBe("png",);
  });

  it("maps the jpg spelling to jpeg", async () => {
    let captured: string | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit,) => {
      captured = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify({ data: [], },), { status: 200, },);
    }) as typeof fetch;

    await generateOpenAI(CONFIG, { prompt: "a castle", n: 1, outputFormat: "jpg", },);

    const parsed = JSON.parse(captured ?? "{}",) as Record<string, unknown>;
    expect(parsed.output_format,).toBe("jpeg",);
  });

  it("builds the size from the numeric dimensions when they are present", async () => {
    let captured: string | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit,) => {
      captured = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify({ data: [], },), { status: 200, },);
    }) as typeof fetch;

    await generateOpenAI(CONFIG, {
      prompt: "a castle",
      n: 1,
      outputFormat: "png",
      size: "1024x1024",
      width: 512,
      height: 768,
    },);

    const parsed = JSON.parse(captured ?? "{}",) as Record<string, unknown>;
    expect(parsed.size,).toBe("512x768",);
  });

  it("sends configured model and b64_json response_format, and resolves apiKeyEnv", async () => {
    const prior = process.env.LEMONADE_API_KEY;
    process.env.LEMONADE_API_KEY = "fake-test-key";
    let capturedBody = "";
    let capturedAuth = "";
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit,) => {
      capturedBody = typeof init?.body === "string" ? init.body : "";
      capturedAuth = new Headers(init?.headers,).get("authorization",) ?? "";
      return new Response(JSON.stringify({ data: [], },), { status: 200, },);
    }) as typeof fetch;

    try {
      await generateOpenAI({
        ...CONFIG,
        model: "sd-test-model",
        apiKeyEnv: "LEMONADE_API_KEY",
      }, { prompt: "a castle", n: 1, outputFormat: "png", },);
    } finally {
      if (prior === undefined) { delete process.env.LEMONADE_API_KEY; }
      else { process.env.LEMONADE_API_KEY = prior; }
    }

    const parsed = JSON.parse(capturedBody,) as Record<string, unknown>;
    expect(parsed.model,).toBe("sd-test-model",);
    expect(parsed.response_format,).toBe("b64_json",);
    expect(capturedAuth,).toBe("Bearer fake-test-key",);
  });

  it("omits model when unset but still sends b64_json response_format", async () => {
    let captured = "";
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit,) => {
      captured = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify({ data: [], },), { status: 200, },);
    }) as typeof fetch;

    await generateOpenAI(CONFIG, { prompt: "a castle", n: 1, outputFormat: "png", },);
    const parsed = JSON.parse(captured,) as Record<string, unknown>;
    expect("model" in parsed,).toBe(false,);
    expect(parsed.response_format,).toBe("b64_json",);
  });
});
