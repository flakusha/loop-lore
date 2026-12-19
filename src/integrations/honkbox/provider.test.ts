// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for integrations/honkbox/provider.ts — Custom-provider wiring. */

import { beforeEach, describe, expect, test, } from "bun:test";
import type { ImageGenOptions, } from "../../generation/image-engine";
import {
  cancelHonkboxJob,
  cancelHonkboxJobOnAbort,
  HonkboxAdmissionError,
  HonkboxCapabilityUnavailableError,
  honkboxChatBaseUrl,
  honkboxCustomProviderConfig,
  honkboxImageBaseUrl,
  type HonkboxProbeResult,
  openHonkboxEventStream,
  parseHonkboxCapabilities,
  readHonkboxFramesResuming,
  runHonkboxChatTurn,
  runHonkboxImageJob,
} from "./index";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = originalFetch;
},);

/** Swap globalThis.fetch for the duration of `fn`; records every URL. */
async function withMockFetch(
  handler: (url: string, init?: RequestInit,) => Response | Promise<Response>,
  fn: (urls: string[],) => Promise<void>,
): Promise<void> {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit,) => {
    const href = String(url,);
    urls.push(href,);
    return handler(href, init,);
  }) as typeof fetch;

  try {
    await fn(urls,);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/** A live, v1 contract with honkbox-owned GPU admission. `featureOverrides`
 * patches individual feature flags for the "unavailable capability" cases. */
function liveProbe(
  featureOverrides: Record<string, unknown> = {},
): HonkboxProbeResult {
  const doc = {
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: {
      vision: { built: true, models: 1, },
      controlnet: { available: false, models: 0, },
      lora: false,
      video: false,
      jobs: true,
      events: true,
      vad: false,
      experimental_ash_sd: false,
      ...featureOverrides,
    },
    formats: { read: ["png",], write: [], limits: {}, },
    auth: { mode: "bearer", },
    storage: { data_dir_present: true, },
    queue: { gpu_slots: 1, queue_wait_secs: 30, retry_after_secs: 1, kinds: [], },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  };

  const parsed = parseHonkboxCapabilities(doc,);
  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

/** From an origin URL or an already `/v1`-inclusive URL. */
function config(baseUrl = "http://127.0.0.1:9010/v1",) {
  return honkboxCustomProviderConfig({ baseUrl, model: "llama", apiKey: "k", },);
}

describe("base URL normalization", () => {
  test("chat keeps /v1 once; image engine gets the origin", () => {
    expect(honkboxChatBaseUrl("http://127.0.0.1:9010///",),).toBe("http://127.0.0.1:9010/v1",);
    expect(honkboxChatBaseUrl("http://127.0.0.1:9010/v1",),).toBe("http://127.0.0.1:9010/v1",);
    expect(honkboxImageBaseUrl("http://127.0.0.1:9010/v1",),).toBe("http://127.0.0.1:9010",);
    expect(config().baseUrl,).toBe("http://127.0.0.1:9010/v1",);
  });
});

describe("runHonkboxChatTurn", () => {
  test("one chat turn through /v1/chat/completions with honkbox owning admission", async () => {
    await withMockFetch(
      () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "hello back", }, finish_reason: "stop", },],
            usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5, },
          },),
          { status: 200, },
        ),
      async (urls,) => {
        const result = await runHonkboxChatTurn(
          { config: config(), probe: liveProbe(), },
          { model: "llama", messages: [{ role: "user", content: "hi", },], params: {}, },
        );

        expect(urls,).toEqual(["http://127.0.0.1:9010/v1/chat/completions",],);
        expect(result.content,).toBe("hello back",);
        expect(result.usage?.totalTokens,).toBe(5,);
      },
    );
  });

  test("admission denial: a loop-lore slot is rejected before any dispatch", async () => {
    await withMockFetch(
      () => new Response("{}", { status: 200, },),
      async (urls,) => {
        expect(runHonkboxChatTurn(
          {
            config: config(),
            probe: liveProbe(),
            localAdmission: true,
          },
          { model: "llama", messages: [{ role: "user", content: "hi", },], params: {}, },
        ),).rejects.toThrow(HonkboxAdmissionError,);

        expect(urls,).toEqual([],);
      },
    );
  });

  test("unavailable capability fails closed", async () => {
    await withMockFetch(
      () => new Response("{}", { status: 200, },),
      async (urls,) => {
        expect(runHonkboxChatTurn(
          { config: config(), probe: { ok: false, reason: "unreachable", detail: "down", }, },
          { model: "llama", messages: [{ role: "user", content: "hi", },], params: {}, },
        ),).rejects.toThrow(HonkboxCapabilityUnavailableError,);

        expect(urls,).toEqual([],);
      },
    );
  });
});

describe("image job and observability", () => {
  test("one image job through /v1/images/generations", async () => {
    await withMockFetch(
      () => new Response(JSON.stringify({ data: [{ b64_json: "YWJj", },], },), { status: 200, },),
      async (urls,) => {
        const outcome = await runHonkboxImageJob(
          { config: config(), probe: liveProbe(), },
          { prompt: "a cat", n: 1, outputFormat: "png", },
        );

        expect(urls,).toEqual(["http://127.0.0.1:9010/v1/images/generations",],);
        expect(outcome.ok,).toBe(true,);
        if (outcome.ok) {
          expect(outcome.images,).toHaveLength(1,);
          expect(outcome.mimeType,).toBe("image/png",);
        }
      },
    );
  });

  test("image job requires the jobs capability", async () => {
    await withMockFetch(
      () => new Response("{}", { status: 200, },),
      async (urls,) => {
        expect(runHonkboxImageJob(
          { config: config(), probe: liveProbe({ jobs: false, },), },
          { prompt: "a cat", n: 1, outputFormat: "png", },
        ),).rejects.toThrow('capability "jobs" is not available',);

        expect(urls,).toEqual([],);
      },
    );
  });

  test("cancelHonkboxJob rejects dot-segment ids before any I/O", async () => {
    await withMockFetch(
      () => new Response("unexpected", { status: 500, },),
      async (urls,) => {
        const opts = { config: config(), probe: liveProbe(), };
        await expect(cancelHonkboxJob(opts, "..",),).rejects.toThrow("one non-dot path segment",);
        expect(urls,).toEqual([],);
      },
    );
  });

  test("mid-run cancel and events stream hit the landed routes", async () => {
    await withMockFetch(
      () => new Response(JSON.stringify({ jobs: [], },), { status: 200, },),
      async (urls,) => {
        const opts = { config: config(), probe: liveProbe(), };
        expect(await cancelHonkboxJob(opts, "job 1",),).toBe(true,);
        const stream = await openHonkboxEventStream(opts,);
        expect(stream.status,).toBe(200,);
        expect(urls,).toEqual([
          "http://127.0.0.1:9010/v1/jobs/job%201/cancel",
          "http://127.0.0.1:9010/v1/events",
        ],);
      },
    );
  });

  test("cancelHonkboxJobOnAbort posts cancel when the signal aborts", async () => {
    await withMockFetch(
      () => new Response("{}", { status: 200, },),
      async (urls,) => {
        const controller = new AbortController();
        const dispose = cancelHonkboxJobOnAbort({ config: config(), probe: liveProbe(), }, "job 9", controller.signal,);
        controller.abort();
        // The cancel fires synchronously into fetch; flush microtasks.
        await Bun.sleep(10,);
        dispose();
        expect(urls,).toEqual(["http://127.0.0.1:9010/v1/jobs/job%209/cancel",],);
      },
    );
  });

  test("resuming reader reopens with ?since= after a premature stream end", async () => {
    let calls = 0;
    await withMockFetch(
      () => {
        calls += 1;
        const body = calls === 1
          ? "id: evt-1\nevent: job_progress\ndata: {}\n\n"
          : "id: evt-2\nevent: job_progress\ndata: {}\n\n";

        return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream", }, },);
      },
      async (urls,) => {
        const ids: string[] = [];
        for await (const envelope of readHonkboxFramesResuming({ config: config(), probe: liveProbe(), },)) {
          if (envelope.id) { ids.push(envelope.id,); }
        }

        expect(ids,).toEqual(["evt-1", "evt-2",],);
        expect(urls,).toEqual([
          "http://127.0.0.1:9010/v1/events",
          "http://127.0.0.1:9010/v1/events?since=evt-1",
        ],);

        expect(calls,).toBe(2,);
      },
    );
  });

  test("events stream carries the resume cursor as ?since= and Last-Event-ID", async () => {
    const headers: unknown[] = [];
    await withMockFetch(
      (_url, init,) => {
        headers.push(init?.headers,);
        return new Response("{}", { status: 200, },);
      },
      async (urls,) => {
        const stream = await openHonkboxEventStream({
          config: config(),
          probe: liveProbe(),
          since: "evt-9",
        },);

        expect(stream.status,).toBe(200,);
        expect(urls,).toEqual(["http://127.0.0.1:9010/v1/events?since=evt-9",],);

        const sent = headers[0] as Headers;
        expect(sent.get("Last-Event-ID",),).toBe("evt-9",);
      },
    );
  });

  test("admission denial also guards the image path", async () => {
    await withMockFetch(
      () => new Response("{}", { status: 200, },),
      async (urls,) => {
        expect(runHonkboxImageJob(
          { config: config(), probe: liveProbe(), localAdmission: true, },
          { prompt: "a cat", n: 1, outputFormat: "png", },
        ),).rejects.toThrow(HonkboxAdmissionError,);

        expect(urls,).toEqual([],);
      },
    );
  });
});

describe("artifact delivery request body", () => {
  /** Run one artifact-delivery image job and return the JSON request body. */
  async function captureBody(
    imageOpts: ImageGenOptions,
  ): Promise<Record<string, unknown>> {
    const bodies: string[] = [];
    await withMockFetch(
      (_url, init,) => {
        bodies.push(String(init?.body ?? "",),);
        return new Response(
          JSON.stringify({
            artifacts: [{ artifact_id: "a1", content_type: "image/png", size_bytes: 3, },],
          },),
          { status: 200, },
        );
      },
      async () => {
        const outcome = await runHonkboxImageJob(
          { config: config(), probe: liveProbe({ artifact_delivery: true, },), },
          imageOpts,
          { artifactDelivery: true, },
        );

        expect(outcome.ok,).toBe(true,);
      },
    );

    return JSON.parse(bodies[0] ?? "{}",) as Record<string, unknown>;
  }

  test("forwards the generation options honkbox accepts", async () => {
    const body = await captureBody({
      prompt: "a cat",
      n: 1,
      outputFormat: "png",
      negativePrompt: "blurry",
      model: "sd-xl",
      samplerName: "euler_a",
      schedulerName: "karras",
      cfgScale: 7.5,
      steps: 30,
      seed: 42,
      enableHr: true,
      hrScale: 2,
      denoise: 0.6,
    },);

    expect(body,).toEqual({
      prompt: "a cat",
      n: 1,
      size: "1024x1024",
      output_format: "png",
      negative_prompt: "blurry",
      sampler: "euler_a",
      scheduler: "karras",
      cfg_scale: 7.5,
      steps: 30,
      seed: 42,
      hires_fix: { scale: 2, denoise: 0.6, },
    },);
  });

  test("a request without options serialises exactly as before", async () => {
    const body = await captureBody({ prompt: "a cat", n: 1, outputFormat: "png", },);

    expect(body,).toEqual({ prompt: "a cat", n: 1, size: "1024x1024", output_format: "png", },);
    expect(Object.keys(body,).sort(),).toEqual(["n", "output_format", "prompt", "size",],);
  });
});

describe("inline image path honours the honkbox limits", () => {
  /** Run one inline image job and return the JSON request body. */
  async function captureInlineBody(
    imageOpts: ImageGenOptions,
  ): Promise<Record<string, unknown>> {
    const bodies: string[] = [];
    await withMockFetch(
      (_url, init,) => {
        bodies.push(String(init?.body ?? "",),);
        return new Response(
          JSON.stringify({ data: [{ b64_json: "YWJj", },], },),
          { status: 200, },
        );
      },
      async () => {
        await runHonkboxImageJob(
          { config: config(), probe: liveProbe(), },
          imageOpts,
        );
      },
    );

    return JSON.parse(bodies[0] ?? "{}",) as Record<string, unknown>;
  }

  test("caps the size, clamps the count and uses an accepted container", async () => {
    const body = await captureInlineBody({
      prompt: "a cat",
      n: 0,
      size: "99999x99999",
      outputFormat: "tiff",
    },);

    expect(body.size,).toBe("2048x2048",);
    expect(body.n,).toBe(1,);
    expect(body.output_format,).toBe("png",);
  });

  test("the numeric dimensions win over the size string", async () => {
    const body = await captureInlineBody({
      prompt: "a cat",
      n: 5,
      width: 99999,
      outputFormat: "JPG",
    },);

    expect(body.size,).toBe("2048x1024",);
    expect(body.n,).toBe(4,);
    expect(body.output_format,).toBe("jpeg",);
  });
});
