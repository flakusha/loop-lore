/**
 * Tests for audio provider registration + resolution.
 *
 * Scope: config-driven ComfyUI registration, resolution order (explicit id,
 * first comfyui, local fallback), and the failure branches.
 */
import { describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema/config";
import { type HonkboxProbeResult, parseHonkboxCapabilities, } from "../../integrations/honkbox/capabilities";
import {
  ensureAudioProviders,
  generateAudio,
  registerAudioProviders,
  resolveAudioProvider,
} from "./engine";
import { getAudioProvider, listAudioProviders, unregisterAudioProvider, } from "./types";

/** Minimal config stub — only the generation.providers.audio slice matters. */
function configWithAudio(audio: { baseUrl: string; workflow: string }[],): Config {
  const providers = audio.map((entry,) => ({
    name: entry.workflow,
    baseUrl: entry.baseUrl,
    apiFamily: "comfyui" as const,
    workflow: entry.workflow,
    timeout: 1_000,
    generationTimeout: 2_000,
  }));

  return { generation: { providers: { openaiCompatible: [], audio: providers, }, }, } as unknown as Config;
}

describe("registerAudioProviders", () => {
  test("registers the local provider with no config", () => {
    registerAudioProviders(undefined,);
    expect(listAudioProviders(),).toContain("local",);
  });

  test("registers one provider per configured ComfyUI entry", () => {
    registerAudioProviders(configWithAudio([
      { baseUrl: "http://localhost:8188", workflow: "txt2audio", },
      { baseUrl: "http://localhost:8189", workflow: "txt2music", },
    ],),);

    const ids = listAudioProviders();
    expect(ids,).toContain("local",);
    expect(ids,).toContain("comfyui:txt2audio",);
    expect(ids,).toContain("comfyui:txt2music",);
    expect(getAudioProvider("comfyui:txt2audio",)?.id,).toBe("comfyui:txt2audio",);
    expect(getAudioProvider("comfyui:absent",),).toBeUndefined();
  });
});

describe("resolveAudioProvider", () => {
  test("rejects an unknown explicit id with 400", () => {
    const resolved = resolveAudioProvider({ provider: "missing", },);
    expect(resolved.ok,).toBe(false,);
    if (resolved.ok) { return; }
    expect(resolved.status,).toBe(400,);
  });

  test("resolves an explicit id over the default order", () => {
    const resolved = resolveAudioProvider({ provider: "local", },);
    expect(resolved.ok,).toBe(true,);
    if (!resolved.ok) { return; }
    expect(resolved.provider.id,).toBe("local",);
  });

  test("prefers comfyui over local when no id is given", () => {
    registerAudioProviders(configWithAudio([{ baseUrl: "http://localhost:8188", workflow: "txt2audio", },],),);
    const resolved = resolveAudioProvider({},);
    expect(resolved.ok,).toBe(true,);
    if (!resolved.ok) { return; }
    expect(resolved.provider.id,).toBe("comfyui:txt2audio",);
  });

  test("falls back to local once comfyui entries are gone", () => {
    for (const id of listAudioProviders().filter((id,) => id.startsWith("comfyui:",))) {
      unregisterAudioProvider(id,);
    }

    const resolved = resolveAudioProvider({},);
    expect(resolved.ok,).toBe(true,);
    if (!resolved.ok) { return; }
    expect(resolved.provider.id,).toBe("local",);
  });

  test("reports 503 when no provider is registered at all", () => {
    for (const id of listAudioProviders()) {
      unregisterAudioProvider(id,);
    }

    const resolved = resolveAudioProvider({},);
    expect(resolved.ok,).toBe(false,);
    if (resolved.ok) { return; }
    expect(resolved.status,).toBe(503,);

    // Restore for sibling suites sharing this process.
    registerAudioProviders(undefined,);
  });
});

describe("generateAudio", () => {
  test("passes the request through the resolved provider", async () => {
    const outcome = await generateAudio({ request: { prompt: "rain", seconds: 1, }, },);
    expect(outcome.ok,).toBe(true,);
    if (!outcome.ok) { return; }
    expect(outcome.mimeType,).toBe("audio/wav",);
    expect(outcome.buffer.length,).toBeGreaterThan(0,);
  });
});

/** Config stub carrying the honkbox endpoint used by the audio engine. */
function configWithHonkbox(audio: { baseUrl: string; workflow: string }[],): Config {
  const config = configWithAudio(audio,);
  const providers = config.generation.providers as { openaiCompatible: unknown[] };
  providers.openaiCompatible = [
    { name: "honkbox", baseUrl: "http://127.0.0.1:19301/v1", },
  ];

  return config;
}

/** Config stub with only an enabled honkbox autoStart endpoint. */
function configWithHonkboxAutoStart(port = 19_301, apiKey?: string,): Config {
  const config = configWithAudio([],);
  config.generation.autoStart = {
    honkbox: { enabled: true, port, ...(apiKey ? { apiKey, } : {}), },
  };

  return config;
}

/** Run one test with the honkbox endpoint env vars cleared. */
async function withoutHonkboxEnv(run: () => Promise<void> | void,): Promise<void> {
  const base = process.env.HONKBOX_BASE_URL;
  const key = process.env.HONKBOX_API_KEY;
  delete process.env.HONKBOX_BASE_URL;
  delete process.env.HONKBOX_API_KEY;
  try {
    await run();
  } finally {
    if (base !== undefined) { process.env.HONKBOX_BASE_URL = base; }
    else { delete process.env.HONKBOX_BASE_URL; }

    if (key !== undefined) { process.env.HONKBOX_API_KEY = key; }
    else { delete process.env.HONKBOX_API_KEY; }
  }
}

/** Minimal probe from the shared parse helper. */
function honkboxProbe(built: boolean,): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities({
    api_version: "1.0.0",
    features: { audio_cpp: { built, stt_families: [], tts_families: [], }, },
  },);

  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

function clearAudioProviders(): void {
  for (const id of listAudioProviders()) { unregisterAudioProvider(id,); }
}

describe("honkbox audio registration", () => {
  test("registers explicit tts:honkbox and stt:honkbox ids when audio.cpp is built", () => {
    clearAudioProviders();
    try {
      registerAudioProviders(configWithHonkbox([],), honkboxProbe(true,),);
      const ids = listAudioProviders();
      expect(ids,).toContain("tts:honkbox",);
      expect(ids,).toContain("stt:honkbox",);
      expect(getAudioProvider("tts:honkbox",)?.id,).toBe("tts:honkbox",);
      expect(getAudioProvider("stt:honkbox",)?.id,).toBe("stt:honkbox",);
    } finally {
      clearAudioProviders();
    }
  });

  test("capability off leaves ambient resolution and explicit ids unchanged", () => {
    clearAudioProviders();
    try {
      registerAudioProviders(
        configWithHonkbox([{ baseUrl: "http://localhost:8188", workflow: "txt2audio", },],),
        honkboxProbe(false,),
      );

      const ids = listAudioProviders();
      expect(ids,).not.toContain("tts:honkbox",);
      expect(ids,).not.toContain("stt:honkbox",);

      const ambient = resolveAudioProvider({},);
      expect(ambient.ok,).toBe(true,);
      if (ambient.ok) { expect(ambient.provider.id,).toBe("comfyui:txt2audio",); }

      const explicit = resolveAudioProvider({ provider: "tts:honkbox", },);
      expect(explicit.ok,).toBe(false,);
    } finally {
      clearAudioProviders();
      registerAudioProviders(undefined,);
    }
  });
});

describe("ensureAudioProviders", () => {
  test("registers tts/stt for an autoStart-only endpoint when audio.cpp is built", async () => {
    await withoutHonkboxEnv(async () => {
      clearAudioProviders();
      const seen: { baseUrl: string; apiKey?: string }[] = [];
      try {
        const ids = await ensureAudioProviders({
          config: configWithHonkboxAutoStart(19_302, "sk-auto",),
          probe: (endpoint,) => {
            seen.push(endpoint,);
            return honkboxProbe(true,);
          },
        },);

        expect(seen,).toEqual([{ baseUrl: "http://127.0.0.1:19302/v1", apiKey: "sk-auto", },],);
        expect(ids,).toContain("tts:honkbox",);
        expect(ids,).toContain("stt:honkbox",);
        expect(getAudioProvider("stt:honkbox",)?.id,).toBe("stt:honkbox",);
      } finally {
        clearAudioProviders();
        registerAudioProviders(undefined,);
      }
    },);
  });

  test("capability off registers no honkbox audio providers and keeps ambient resolution unchanged", async () => {
    await withoutHonkboxEnv(async () => {
      clearAudioProviders();
      try {
        await ensureAudioProviders({
          config: configWithHonkboxAutoStart(19_303,),
          probe: () => honkboxProbe(false,),
        },);

        const ids = listAudioProviders();
        expect(ids,).not.toContain("tts:honkbox",);
        expect(ids,).not.toContain("stt:honkbox",);
        const ambient = resolveAudioProvider({},);
        expect(ambient.ok,).toBe(true,);
        if (ambient.ok) { expect(ambient.provider.id,).toBe("local",); }
      } finally {
        clearAudioProviders();
        registerAudioProviders(undefined,);
      }
    },);
  });

  test("repeated ensure is idempotent", async () => {
    await withoutHonkboxEnv(async () => {
      clearAudioProviders();
      try {
        const config = configWithHonkboxAutoStart(19_304,);
        let probes = 0;
        const probe = () => {
          probes += 1;
          return honkboxProbe(true,);
        };

        const first = await ensureAudioProviders({ config, probe, },);
        const second = await ensureAudioProviders({ config, probe, },);

        expect(second,).toEqual(first,);
        expect(second.filter((id,) => id === "stt:honkbox").length,).toBe(1,);
        expect(second.filter((id,) => id === "tts:honkbox").length,).toBe(1,);
        expect(probes,).toBe(2,);
      } finally {
        clearAudioProviders();
        registerAudioProviders(undefined,);
      }
    },);
  });
});
