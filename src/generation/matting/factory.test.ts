// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Matting provider factory tests - backend resolution matrix over the
 * `generation.matting` config section, the configured honkbox provider
 * instance and honkbox's shared capabilities.
 * Pure construction: no network. The honkbox env vars are pinned per test
 * (deleted before, restored after) so the endpoint resolution is deterministic;
 * the wire-shape tests stub `globalThis.fetch` and restore it in a `finally`
 * block.
 * Resource contract: each test owns a unique honkbox base URL - its own
 * capabilities-cache key - and the `globalThis.fetch` stub while it runs.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import {
  HonkboxAdmissionError,
  type HonkboxProbeResult,
  type HonkboxProbeSuccess,
  parseHonkboxCapabilities,
} from "../../integrations/honkbox/capabilities";
import { resolveMattingProvider, resolveMattingProviderWithProbe, } from "./factory";
import { createHonkboxMattingProvider, } from "./honkbox-provider";

/** Provider instance name the factory looks for in the config file. */
const HONKBOX_PROVIDER_NAME = "honkbox";

/** A one-pixel PNG header - enough for the PNG magic check. */
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1,],);

/** Minimal config cast - factory only reads generation.matting + providers. */
function makeConfig(
  matting: Record<string, unknown> | undefined,
  sdProviders: Array<Record<string, unknown>> = [],
  honkboxProvider?: Record<string, unknown>,
): Config {
  return {
    generation: {
      matting,
      providers: {
        sd: sdProviders,
        ...(honkboxProvider ? { openaiCompatible: [honkboxProvider,], } : {}),
      },
    },
  } as unknown as Config;
}

/** A config-file honkbox provider instance pointing at `baseUrl`. */
function honkboxInstance(baseUrl: string, apiKey?: string,): Record<string, unknown> {
  return {
    name: HONKBOX_PROVIDER_NAME,
    label: "Honkbox",
    baseUrl,
    ...(apiKey ? { apiKey, } : {}),
    model: "local-chat",
    timeout: 60_000,
    retries: 2,
    allowUserApiKey: false,
    models: {},
  };
}

const comfyProvider = {
  name: "comfy",
  apiFamily: "comfyui",
  baseUrl: "http://127.0.0.1:8188",
  models: { edit: ["qwen-image-edit",], },
};

/** One capability fixture drives every decision-table row. */
function honkboxFixture(mattingAvailable: boolean | undefined,): HonkboxProbeSuccess {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    image_ops: {
      ops: ["matting",],
      ...(mattingAvailable === undefined ? {} : { matting_available: mattingAvailable, }),
    },
  },);

  if (!parsed.ok) { throw new Error("capability fixture rejected",); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

/** The capabilities document honkbox answers on `/v1/capabilities`. */
function capabilitiesBody(mattingAvailable: boolean,): Record<string, unknown> {
  return {
    api_version: "v1",
    image_ops: { ops: ["matting",], matting_available: mattingAvailable, },
  };
}

/**
 * Run `body` with `globalThis.fetch` stubbed; the stub is restored after.
 * @param handler - answers one request
 * @param body - the work to run while the stub is installed
 * @returns whatever `body` returns
 */
async function withStubbedFetch<T,>(
  handler: (url: string, init?: RequestInit,) => Response | Promise<Response>,
  body: (calls: string[],) => Promise<T>,
): Promise<T> {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url,);
    return await handler(url, init,);
  }) as unknown as typeof fetch;

  try {
    return await body(calls,);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const originalBaseUrl = process.env.HONKBOX_BASE_URL;
const originalApiKey = process.env.HONKBOX_API_KEY;

beforeEach(() => {
  delete process.env.HONKBOX_BASE_URL;
  delete process.env.HONKBOX_API_KEY;
},);

afterEach(() => {
  if (originalBaseUrl === undefined) {
    delete process.env.HONKBOX_BASE_URL;
  } else {
    process.env.HONKBOX_BASE_URL = originalBaseUrl;
  }

  if (originalApiKey === undefined) {
    delete process.env.HONKBOX_API_KEY;
  } else {
    process.env.HONKBOX_API_KEY = originalApiKey;
  }
},);

describe("resolveMattingProvider", () => {
  test("returns null when the section is absent or backend none", () => {
    expect(resolveMattingProvider(makeConfig(undefined,), undefined,),).toBeNull();
    expect(
      resolveMattingProvider(makeConfig({ backend: "none", endpoint: "http://x", },), undefined,),
    ).toBeNull();
  });

  test("explicit rembg backend builds the rembg provider", () => {
    const provider = resolveMattingProvider(
      makeConfig({ backend: "rembg", endpoint: "http://127.0.0.1:7000", model: "isnet", },),
      undefined,
    );

    expect(provider?.name,).toBe("rembg:isnet",);
  });

  test("explicit http backend builds the generic provider", () => {
    const provider = resolveMattingProvider(
      makeConfig({ backend: "http", endpoint: "http://127.0.0.1:9000/mat", },),
      undefined,
    );

    expect(provider?.name,).toBe("http",);
  });

  test("explicit honkbox backend builds the honkbox provider", () => {
    const provider = resolveMattingProvider(
      makeConfig(
        { backend: "honkbox", },
        [],
        honkboxInstance("http://127.0.0.1:9020/v1",),
      ),
      undefined,
    );

    expect(provider?.name,).toBe("honkbox",);
  });

  test("honkbox provider constructs directly with a name and entrypoint", () => {
    const provider = createHonkboxMattingProvider({ baseUrl: "http://127.0.0.1:9021/v1", },);
    expect(provider.name,).toBe("honkbox",);
    expect(typeof provider.removeBackground,).toBe("function",);
  });

  test("explicit honkbox backend without a configured endpoint is null", () => {
    expect(resolveMattingProvider(makeConfig({ backend: "honkbox", },), undefined,),).toBeNull();
  });

  test("auto prefers comfy when a comfyui sd provider exists", () => {
    const provider = resolveMattingProvider(
      makeConfig(
        { backend: "auto", },
        [comfyProvider, { name: "llama", apiFamily: "sdcpp", endpoint: "http://x", },],
      ),
      undefined,
    );

    expect(provider?.name,).toBe("comfy:birefnet.safetensors",);
  });

  test("auto falls back to rembg, then http, then null", () => {
    const rembg = resolveMattingProvider(
      makeConfig({ backend: "auto", endpoint: "http://r", model: "isnet", },),
      undefined,
    );

    expect(rembg?.name,).toBe("rembg:isnet",);

    const http = resolveMattingProvider(
      makeConfig({ backend: "auto", endpoint: "http://e", },),
      undefined,
    );

    expect(http?.name,).toBe("http",);

    expect(resolveMattingProvider(makeConfig({ backend: "auto", },), undefined,),).toBeNull();
  });

  test("comfy backend without a comfyui sd provider is null", () => {
    expect(
      resolveMattingProvider(makeConfig({ backend: "comfy", },), undefined,),
    ).toBeNull();
  });

  test("auto puts honkbox first once a probe proves it can serve matting", () => {
    const config = makeConfig({ backend: "auto", }, [], honkboxInstance("http://127.0.0.1:9011/v1",),);

    expect(resolveMattingProvider(config, honkboxFixture(true,),)?.name,).toBe("honkbox",);
    // No probe yet: honkbox is not known capable, so it goes last — with no
    // local backend it is still the only candidate.
    expect(resolveMattingProvider(config, undefined,)?.name,).toBe("honkbox",);
  });

  test("the probed resolver fetches the honkbox capability on a cold cache", async () => {
    // Unique port: no earlier test cached a probe for this endpoint.
    const config = makeConfig({ backend: "auto", }, [], honkboxInstance("http://127.0.0.1:9022/v1",),);

    await withStubbedFetch(
      (url,) =>
        url.includes("/capabilities",)
          ? Response.json(capabilitiesBody(true,),)
          : new Response("not found", { status: 404, },),
      async (calls,) => {
        const provider = await resolveMattingProviderWithProbe(config,);

        expect(provider?.name,).toBe("honkbox",);
        expect(calls.some((url,) => url.includes("/capabilities",)),).toBe(true,);
      },
    );
  });

  test("decision table: honkbox availability vs explicit backend", () => {
    expect(honkboxFixture(true,).capabilities.imageOps?.mattingAvailable,).toBe(true,);

    const rows: Array<{
      label: string;
      backend: string;
      probe: HonkboxProbeResult | undefined;
      expected: string;
      model?: string;
    }> = [
      {
        label: "available + local comfy → honkbox",
        backend: "auto",
        probe: honkboxFixture(true,),
        expected: "honkbox",
      },
      {
        label: "no probe yet + local comfy → local comfy",
        backend: "auto",
        probe: undefined,
        expected: "comfy:birefnet.safetensors",
      },
      {
        label: "unavailable → local comfy",
        backend: "auto",
        probe: honkboxFixture(false,),
        expected: "comfy:birefnet.safetensors",
      },
      {
        label: "capability absent → local comfy",
        backend: "auto",
        probe: honkboxFixture(undefined,),
        expected: "comfy:birefnet.safetensors",
      },
      {
        label: "explicit comfy wins over honkbox",
        backend: "comfy",
        probe: honkboxFixture(true,),
        expected: "comfy:birefnet.safetensors",
      },
      {
        label: "explicit rembg wins over honkbox",
        backend: "rembg",
        probe: honkboxFixture(true,),
        expected: "rembg:isnet",
        model: "isnet",
      },
    ];

    for (const row of rows) {
      const config = makeConfig(
        {
          backend: row.backend,
          endpoint: "http://127.0.0.1:7000",
          // `model` is the rembg model; comfy keeps its own default.
          ...(row.model ? { model: row.model, } : {}),
        },
        [comfyProvider,],
        honkboxInstance("http://127.0.0.1:9012/v1",),
      );

      expect(resolveMattingProvider(config, row.probe,)?.name, row.label,).toBe(row.expected,);
    }
  });

  test("the configured honkbox instance supplies the base URL, not only the env var", async () => {
    process.env.HONKBOX_BASE_URL = "http://127.0.0.1:9999/v1";
    const provider = resolveMattingProvider(
      makeConfig({ backend: "honkbox", }, [], honkboxInstance("http://127.0.0.1:9013/v1",),),
      undefined,
    );

    expect(provider?.name,).toBe("honkbox",);

    const calls = await withStubbedFetch(
      (url,) =>
        url.endsWith("/capabilities",)
          ? Response.json(capabilitiesBody(true,),)
          : Response.json({ outputs: [{ b64_json: PNG.toString("base64",), },], },),
      async (seen,) => {
        await provider?.removeBackground(PNG,);
        return seen;
      },
    );

    expect(calls.some((url,) => url.startsWith("http://127.0.0.1:9013/v1",)),).toBe(true,);
    expect(calls.some((url,) => url.startsWith("http://127.0.0.1:9999",)),).toBe(false,);
  });

  test("an enabled auto-start config supplies the endpoint with its /v1 base URL", async () => {
    const config = {
      generation: {
        matting: { backend: "auto", },
        providers: { sd: [], },
        autoStart: { honkbox: { enabled: true, port: 9017, }, },
      },
    } as unknown as Config;

    await withStubbedFetch(
      (url,) =>
        url.endsWith("/capabilities",)
          ? Response.json(capabilitiesBody(true,),)
          : new Response("not found", { status: 404, },),
      async (calls,) => {
        const provider = await resolveMattingProviderWithProbe(config,);

        expect(provider?.name,).toBe("honkbox",);
        expect(calls.some((url,) => url === "http://127.0.0.1:9017/v1/capabilities"),).toBe(true,);
      },
    );
  });

  test("honkbox request body sends inputs as data_uri objects", async () => {
    let captured: Record<string, unknown> | undefined;
    const provider = resolveMattingProvider(
      makeConfig({ backend: "auto", }, [], honkboxInstance("http://127.0.0.1:9014/v1",),),
      honkboxFixture(true,),
    );

    expect(provider?.name,).toBe("honkbox",);

    await withStubbedFetch(
      (url, init,) => {
        if (url.endsWith("/capabilities",)) { return Response.json(capabilitiesBody(true,),); }
        captured = JSON.parse(String(init?.body ?? "",),) as Record<string, unknown>;
        return Response.json({ outputs: [{ b64_json: PNG.toString("base64",), },], },);
      },
      async () => {
        const out = await provider?.removeBackground(PNG,);
        expect(out?.length,).toBe(PNG.length,);
      },
    );

    expect(captured?.command,).toBe("matting",);
    const inputs = captured?.inputs as Array<Record<string, unknown>> | undefined;
    expect(Array.isArray(inputs,),).toBe(true,);
    expect(inputs?.length,).toBe(1,);
    expect(Object.keys(inputs?.[0] ?? {},),).toEqual(["data_uri",],);
    expect(String(inputs?.[0]?.data_uri,).startsWith("data:image/png;base64,",),).toBe(true,);
  });

  test("auto falls back to the local backend when honkbox cannot serve the call", async () => {
    const provider = resolveMattingProvider(
      makeConfig(
        { backend: "auto", endpoint: "http://127.0.0.1:7000/mat", },
        [],
        honkboxInstance("http://127.0.0.1:9015/v1",),
      ),
      honkboxFixture(true,),
    );

    expect(provider?.name,).toBe("honkbox",);

    const calls = await withStubbedFetch(
      (url,) => {
        if (url.endsWith("/capabilities",)) { return Response.json(capabilitiesBody(true,),); }
        if (url.endsWith("/image-ops",)) {
          return Response.json({ error: "matting_unavailable", }, { status: 501, },);
        }

        return new Response(PNG, { headers: { "content-type": "image/png", }, },);
      },
      async (seen,) => {
        const out = await provider?.removeBackground(PNG,);
        expect(out?.length,).toBe(PNG.length,);
        return seen;
      },
    );

    expect(calls.some((url,) => url.endsWith("/image-ops",)),).toBe(true,);
    expect(calls.some((url,) => url === "http://127.0.0.1:7000/mat"),).toBe(true,);
    // The chain reports the backend that actually served the cut-out.
    expect(provider?.name,).toBe("http",);
  });

  test("auto falls back to the local backend when there is no probe", async () => {
    const provider = resolveMattingProvider(
      makeConfig(
        { backend: "auto", endpoint: "http://127.0.0.1:7000/mat", },
        [],
        honkboxInstance("http://127.0.0.1:9016/v1",),
      ),
      undefined,
    );

    // No probe means honkbox is not known capable: it goes last, so the local
    // backend serves the call directly.
    expect(provider?.name,).toBe("http",);

    const calls = await withStubbedFetch(
      () => new Response(PNG, { headers: { "content-type": "image/png", }, },),
      async (seen,) => {
        const out = await provider?.removeBackground(PNG,);
        expect(out?.length,).toBe(PNG.length,);
        return seen;
      },
    );

    expect(calls.some((url,) => url.endsWith("/capabilities",)),).toBe(false,);
    expect(calls.some((url,) => url === "http://127.0.0.1:7000/mat"),).toBe(true,);
    expect(provider?.name,).toBe("http",);
  });
});

describe("honkbox matting admission", () => {
  test("a local GPU slot is denied when honkbox owns admission", async () => {
    const provider = createHonkboxMattingProvider({
      baseUrl: "http://127.0.0.1:9031/v1",
      localAdmission: true,
    },);

    const run = withStubbedFetch(
      (url,) =>
        url.endsWith("/capabilities",)
          ? Response.json({ ...capabilitiesBody(true,), queue: { gpu_slots: 1, }, },)
          : new Response("unexpected image-op", { status: 500, },),
      async (seen,) => {
        await provider.removeBackground(PNG,);
        return seen;
      },
    );

    expect(run,).rejects.toBeInstanceOf(HonkboxAdmissionError,);
    const seen = await run.catch(() => [] as string[]);
    expect(seen.some((url,) => url.endsWith("/image-ops",)),).toBe(false,);
  });

  test("the CPU image-op route keeps serving without a local slot", async () => {
    const provider = createHonkboxMattingProvider({ baseUrl: "http://127.0.0.1:9032/v1", },);
    const out = await withStubbedFetch(
      (url,) =>
        url.endsWith("/capabilities",)
          ? Response.json({ ...capabilitiesBody(true,), queue: { gpu_slots: 1, }, },)
          : Response.json({ outputs: [{ b64_json: PNG.toString("base64",), },], },),
      async () => await provider.removeBackground(PNG,),
    );

    expect(out.length,).toBe(PNG.length,);
  });

  test("an unreachable probe is not reported as double admission", async () => {
    const provider = createHonkboxMattingProvider({
      baseUrl: "http://127.0.0.1:9033/v1",
      localAdmission: true,
    },);

    const run = withStubbedFetch(
      () => new Response("down", { status: 503, },),
      async () => await provider.removeBackground(PNG,),
    );

    expect(run,).rejects.toThrow("honkbox capabilities unavailable",);
    expect(run,).rejects.not.toBeInstanceOf(HonkboxAdmissionError,);
    await run.catch(() => undefined);
  });
});
