/**
 * Tests for the honkbox STT provider: native WAV transcript, subtitle
 * response formats, capability gate and error paths. Transport is stubbed.
 */
import { describe, expect, test, } from "bun:test";
import {
  type HonkboxProbeResult,
  parseHonkboxCapabilities,
} from "../../../integrations/honkbox/capabilities";
import { createHonkboxSttProvider, } from "./honkbox-stt";

/** RIFF marker is enough — the provider only forwards the bytes. */
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0x00,],);

/** Each test owns a distinct loopback port so stubs never collide. */
function baseUrl(port: number,): string {
  return `http://127.0.0.1:${port}/v1`;
}

/** Real shared parse helper, minimal capabilities document. */
function probe(built: boolean, families: string[] = ["qwen3_asr",],): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities({
    api_version: "1.0.0",
    features: {
      audio_cpp: { built, stt_families: families, tts_families: [], },
      vad: true,
    },
  },);

  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

/** Capture the fetch stub while it runs, then restore the global. */
async function withStubbedFetch(
  stub: (url: string, init: RequestInit,) => Response | Promise<Response>,
  run: (calls: { url: string; init: RequestInit }[],) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit,) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit, },);
    return stub(url, requestInit,);
  }) as unknown as typeof fetch;

  try {
    await run(calls,);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe("createHonkboxSttProvider", () => {
  test("posts WAV bytes to /v1/transcribe and returns a typed transcript", async () => {
    const url = baseUrl(19201,);
    const provider = createHonkboxSttProvider({ baseUrl: url, apiKey: "secret", probe: probe(true,), },);
    expect(provider.id,).toBe("stt:honkbox",);

    const transcript = {
      backend_id: "stub-stt",
      text: "hello world",
      segments: [{ start_ms: 0, end_ms: 900, text: "hello world", },],
      millis: 42,
    };

    await withStubbedFetch(
      () =>
        new Response(JSON.stringify(transcript,), {
          status: 200,
          headers: { "content-type": "application/json", },
        },),
      async (calls,) => {
        const outcome = await provider.transcribe({ audio: WAV, },);

        expect(calls.length,).toBe(1,);
        expect(calls[0]!.url,).toBe(`${url}/v1/transcribe?model=qwen3_asr`,);
        expect(calls[0]!.init.method,).toBe("POST",);
        const headers = new Headers(calls[0]!.init.headers,);
        expect(headers.get("Authorization",),).toBe("Bearer secret",);
        expect(headers.get("Content-Type",),).toBe("audio/wav",);
        expect([...(calls[0]!.init.body as Uint8Array),],).toEqual([...WAV,],);

        expect(outcome.ok,).toBe(true,);
        if (!outcome.ok) { return; }
        expect(outcome.text,).toBe("hello world",);
        expect(outcome.mimeType,).toBe("application/json",);
        expect(outcome.transcript?.backendId,).toBe("stub-stt",);
        expect(outcome.transcript?.millis,).toBe(42,);
        expect(outcome.transcript?.segments[0],).toEqual({
          startMs: 0,
          endMs: 900,
          text: "hello world",
        },);
      },
    );
  });

  test("renders vtt through the documented multipart transcription route", async () => {
    const url = baseUrl(19202,);
    const provider = createHonkboxSttProvider({ baseUrl: url, probe: probe(true,), },);

    await withStubbedFetch(
      () =>
        new Response("WEBVTT\n\n00:00:00.000 --> 00:00:00.900\nhello\n", {
          status: 200,
          headers: { "content-type": "text/vtt", },
        },),
      async (calls,) => {
        const outcome = await provider.transcribe({ audio: WAV, responseFormat: "vtt", },);

        expect(calls.length,).toBe(1,);
        expect(calls[0]!.url,).toBe(`${url}/v1/audio/transcriptions`,);
        expect(calls[0]!.init.body,).toBeInstanceOf(FormData,);
        const form = calls[0]!.init.body as FormData;
        expect(form.get("response_format",),).toBe("vtt",);
        expect(form.get("model",),).toBe("qwen3_asr",);
        expect(form.get("file",),).toBeInstanceOf(Blob,);

        expect(outcome.ok,).toBe(true,);
        if (!outcome.ok) { return; }
        expect(outcome.text,).toContain("WEBVTT",);
        expect(outcome.mimeType,).toBe("text/vtt",);
        expect(outcome.transcript,).toBeUndefined();
      },
    );
  });

  test("fails closed with 503 when audio.cpp is not built", async () => {
    const url = baseUrl(19203,);
    const provider = createHonkboxSttProvider({ baseUrl: url, probe: probe(false,), },);

    await withStubbedFetch(
      () => {
        throw new Error("no fetch expected",);
      },
      async (calls,) => {
        const outcome = await provider.transcribe({ audio: WAV, },);
        expect(calls.length,).toBe(0,);
        expect(outcome.ok,).toBe(false,);
        if (outcome.ok) { return; }
        expect(outcome.status,).toBe(503,);
      },
    );
  });

  test("surfaces honkbox text error status and reason", async () => {
    const url = baseUrl(19204,);
    const provider = createHonkboxSttProvider({ baseUrl: url, probe: probe(true,), },);

    await withStubbedFetch(
      () =>
        new Response("unsupported content-type application/json", {
          status: 415,
          headers: { "content-type": "text/plain", },
        },),
      async () => {
        const outcome = await provider.transcribe({ audio: WAV, },);
        expect(outcome.ok,).toBe(false,);
        if (outcome.ok) { return; }
        expect(outcome.status,).toBe(415,);
        expect(outcome.error,).toContain("unsupported content-type",);
      },
    );
  });

  test("rejects empty audio before contacting honkbox", async () => {
    const url = baseUrl(19205,);
    const provider = createHonkboxSttProvider({ baseUrl: url, probe: probe(true,), },);

    await withStubbedFetch(
      () => {
        throw new Error("no fetch expected",);
      },
      async (calls,) => {
        const outcome = await provider.transcribe({ audio: new Uint8Array(0,), },);
        expect(calls.length,).toBe(0,);
        expect(outcome.ok,).toBe(false,);
        if (outcome.ok) { return; }
        expect(outcome.status,).toBe(400,);
      },
    );
  });

  test("generate() is explicit about the STT-only provider", async () => {
    const provider = createHonkboxSttProvider({ baseUrl: baseUrl(19206,), probe: probe(true,), },);
    const outcome = await provider.generate({ prompt: "hi", seconds: 1, },);
    expect(outcome.ok,).toBe(false,);
    if (outcome.ok) { return; }
    expect(outcome.status,).toBe(400,);
    expect(outcome.error,).toContain("transcribe()",);
  });

  test("srt subtitles carry query overrides and use the SubRip mime type", async () => {
    const url = baseUrl(19207,);
    const provider = createHonkboxSttProvider({
      baseUrl: url,
      language: "en",
      probe: probe(true,),
      sampleRate: 16_000,
    },);

    await withStubbedFetch(
      () => new Response("1\n00:00:00,000 --> 00:00:00,900\nhello\n", { status: 200, },),
      async (calls,) => {
        const outcome = await provider.transcribe({ audio: WAV, responseFormat: "srt", },);

        expect(calls[0]!.url,).toBe(`${url}/v1/audio/transcriptions`,);
        const form = calls[0]!.init.body as FormData;
        expect(form.get("response_format",),).toBe("srt",);
        expect(form.get("language",),).toBe("en",);
        expect(form.get("sample_rate",),).toBe("16000",);

        expect(outcome.ok,).toBe(true,);
        if (!outcome.ok) { return; }
        expect(outcome.text,).toContain("00:00:00,000",);
        expect(outcome.mimeType,).toBe("application/x-subrip",);
      },
    );
  });
});
