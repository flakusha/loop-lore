/**
 * Tests for the honkbox TTS provider: POST shape, raw WAV passthrough,
 * capability gate and honkbox error bodies. Transport is stubbed; no server.
 */
import { describe, expect, test, } from "bun:test";
import {
  type HonkboxProbeResult,
  parseHonkboxCapabilities,
} from "../../../integrations/honkbox/capabilities";
import type { AudioGenRequest, } from "../types";
import {
  createHonkboxTtsProvider,
  discoverHonkboxTtsVoices,
  peekHonkboxTtsVoices,
} from "./honkbox-tts";

/** One request shape; extra fields override the base request. */
function request(prompt: string, extra: Partial<AudioGenRequest> = {},): AudioGenRequest {
  return { prompt, seconds: 1, ...extra, };
}

/** Each test owns a distinct loopback port so stubs never collide. */
function baseUrl(port: number,): string {
  return `http://127.0.0.1:${port}/v1`;
}

/** Real shared parse helper, minimal capabilities document. */
function probe(built: boolean, families: string[] = ["kokoro",],): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities({
    api_version: "1.0.0",
    features: {
      audio_cpp: { built, stt_families: [], tts_families: families, },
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

describe("createHonkboxTtsProvider", () => {
  test("posts text to /v1/synthesize without a voice by default and returns WAV bytes", async () => {
    const url = baseUrl(19101,);
    const provider = createHonkboxTtsProvider({ baseUrl: url, apiKey: "secret", probe: probe(true,), },);
    expect(provider.id,).toBe("tts:honkbox",);

    const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0x00,],);
    await withStubbedFetch(
      () => new Response(bytes, { status: 200, headers: { "content-type": "audio/wav", }, },),
      async (calls,) => {
        const outcome = await provider.generate(request("hello",),);

        expect(calls.length,).toBe(1,);
        expect(calls[0]!.url,).toBe(`${url}/v1/synthesize`,);
        expect(calls[0]!.init.method,).toBe("POST",);
        const headers = new Headers(calls[0]!.init.headers,);
        expect(headers.get("Authorization",),).toBe("Bearer secret",);
        expect(headers.get("Content-Type",),).toBe("application/json",);
        const body = JSON.parse(String(calls[0]!.init.body,),) as Record<string, unknown>;
        expect(body.text,).toBe("hello",);
        // The engine-family label is never sent as the voice wire field.
        expect("voice" in body,).toBe(false,);
        expect(typeof body.model,).toBe("string",);

        expect(outcome.ok,).toBe(true,);
        if (!outcome.ok) { return; }
        expect(outcome.mimeType,).toBe("audio/wav",);
        expect([...outcome.buffer,],).toEqual([...bytes,],);
      },
    );
  });

  test("an explicit voice overrides the probed family", async () => {
    const url = baseUrl(19102,);
    const provider = createHonkboxTtsProvider({
      baseUrl: url,
      probe: probe(true,),
      voice: "af-heart",
    },);

    await withStubbedFetch(
      () => new Response(new Uint8Array([1,],), { status: 200, },),
      async (calls,) => {
        await provider.generate(request("hello",),);
        const body = JSON.parse(String(calls[0]!.init.body,),) as Record<string, unknown>;
        expect(body.voice,).toBe("af-heart",);
      },
    );
  });

  test("a request voice overrides the factory voice", async () => {
    const url = baseUrl(19102,);
    const provider = createHonkboxTtsProvider({
      baseUrl: url,
      probe: probe(true,),
      voice: "af-heart",
    },);

    await withStubbedFetch(
      () => new Response(new Uint8Array([1,],), { status: 200, },),
      async (calls,) => {
        await provider.generate(request("hello", { voice: " am-adam ", },),);
        const body = JSON.parse(String(calls[0]!.init.body,),) as Record<string, unknown>;
        expect(body.voice,).toBe("am-adam",);
      },
    );
  });

  test("ignores speaker and emotion: only voice is on the honkbox wire", async () => {
    const url = baseUrl(19111,);
    const provider = createHonkboxTtsProvider({ baseUrl: url, probe: probe(true,), },);

    await withStubbedFetch(
      () => new Response(new Uint8Array([1,],), { status: 200, },),
      async (calls,) => {
        const outcome = await provider.generate(
          request("hello", { voice: "af-heart", speaker: "Iria", emotion: "warm", },),
        );

        expect(outcome.ok,).toBe(true,);
        const body = JSON.parse(String(calls[0]!.init.body,),) as Record<string, unknown>;
        expect(body.voice,).toBe("af-heart",);
        // speaker/emotion are not part of /v1/synthesize: ignored, never sent.
        expect("speaker" in body,).toBe(false,);
        expect("emotion" in body,).toBe(false,);
      },
    );
  });

  test("fails closed with 503 when audio.cpp is not built", async () => {
    const url = baseUrl(19103,);
    const provider = createHonkboxTtsProvider({ baseUrl: url, probe: probe(false,), },);

    await withStubbedFetch(
      () => {
        throw new Error("no fetch expected",);
      },
      async (calls,) => {
        const outcome = await provider.generate(request("hello",),);
        expect(calls.length,).toBe(0,);
        expect(outcome.ok,).toBe(false,);
        if (outcome.ok) { return; }
        expect(outcome.status,).toBe(503,);
        expect(outcome.error,).toMatch(/unavailable/i,);
      },
    );
  });

  test("surfaces honkbox plain-text error status and reason", async () => {
    const url = baseUrl(19104,);
    const provider = createHonkboxTtsProvider({ baseUrl: url, probe: probe(true,), },);

    await withStubbedFetch(
      () =>
        new Response("unknown model slug", {
          status: 400,
          headers: { "content-type": "text/plain; charset=utf-8", },
        },),
      async () => {
        const outcome = await provider.generate(request("hello",),);
        expect(outcome.ok,).toBe(false,);
        if (outcome.ok) { return; }
        expect(outcome.status,).toBe(400,);
        expect(outcome.error,).toContain("unknown model slug",);
      },
    );
  });

  test("reads an OpenAI-shaped JSON error envelope", async () => {
    const url = baseUrl(19105,);
    const provider = createHonkboxTtsProvider({ baseUrl: url, probe: probe(true,), },);

    await withStubbedFetch(
      () =>
        new Response(JSON.stringify({ error: { message: "GPU slot busy", }, },), {
          status: 429,
          headers: { "content-type": "application/json", },
        },),
      async () => {
        const outcome = await provider.generate(request("hello",),);
        expect(outcome.ok,).toBe(false,);
        if (outcome.ok) { return; }
        expect(outcome.status,).toBe(429,);
        expect(outcome.error,).toContain("GPU slot busy",);
      },
    );
  });

  test("rejects blank text before contacting honkbox", async () => {
    const url = baseUrl(19106,);
    const provider = createHonkboxTtsProvider({ baseUrl: url, probe: probe(true,), },);

    await withStubbedFetch(
      () => {
        throw new Error("no fetch expected",);
      },
      async (calls,) => {
        const outcome = await provider.generate(request("   ",),);
        expect(calls.length,).toBe(0,);
        expect(outcome.ok,).toBe(false,);
        if (outcome.ok) { return; }
        expect(outcome.status,).toBe(400,);
      },
    );
  });

  test("uses the explicit model and omits voice when no family is advertised", async () => {
    const url = baseUrl(19107,);
    const provider = createHonkboxTtsProvider({
      baseUrl: url,
      model: "kokoro-cpu",
      probe: probe(true, [],),
    },);

    await withStubbedFetch(
      () => new Response(new Uint8Array([1,],), { status: 200, },),
      async (calls,) => {
        const outcome = await provider.generate(request("hello",),);
        const body = JSON.parse(String(calls[0]!.init.body,),) as Record<string, unknown>;

        expect(body.model,).toBe("kokoro-cpu",);
        expect("voice" in body,).toBe(false,);
        expect(outcome.ok,).toBe(true,);
        if (!outcome.ok) { return; }
        expect(outcome.mimeType,).toBe("audio/wav",);
      },
    );
  });
});

describe("discoverHonkboxTtsVoices", () => {
  test("parses voice ids, caches the read, and peeks the cache", async () => {
    const url = baseUrl(19108,);
    let fetches = 0;
    await withStubbedFetch(
      () => {
        fetches += 1;
        return Response.json({
          object: "list",
          data: [{ id: "af-heart", object: "voice", }, { id: "am-adam", object: "voice", }, { bad: true, },],
        },);
      },
      async () => {
        expect(await discoverHonkboxTtsVoices({ baseUrl: url, apiKey: "secret", },),).toEqual([
          "af-heart",
          "am-adam",
        ],);

        expect(await discoverHonkboxTtsVoices({ baseUrl: url, },),).toEqual(["af-heart", "am-adam",],);
        expect(fetches,).toBe(1,);
        expect(peekHonkboxTtsVoices(url,),).toEqual(["af-heart", "am-adam",],);
      },
    );
  });

  test("empty data[] is empty voices (not an error), and failures are not cached", async () => {
    const emptyUrl = baseUrl(19109,);
    await withStubbedFetch(
      () => Response.json({ object: "list", data: [], },),
      async () => {
        expect(await discoverHonkboxTtsVoices({ baseUrl: emptyUrl, },),).toEqual([],);
      },
    );

    const downUrl = baseUrl(19110,);
    let fetches = 0;
    await withStubbedFetch(
      () => {
        fetches += 1;
        return new Response("boom", { status: 500, },);
      },
      async () => {
        expect(await discoverHonkboxTtsVoices({ baseUrl: downUrl, },),).toEqual([],);
        expect(peekHonkboxTtsVoices(downUrl,),).toBeUndefined();
        await discoverHonkboxTtsVoices({ baseUrl: downUrl, },);
        expect(fetches,).toBe(2,);
      },
    );
  });
});
