// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Audio generation engine — provider registration + request dispatch.
 *
 * Resolution order: explicit `provider` id, the first registered ComfyUI
 * provider, then the builtin "local" procedural provider (always available).
 */
import type { Config, } from "../../config/schema/config";
import {
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
  peekHonkboxCapabilities,
} from "../../integrations/honkbox/capabilities";
import { createComfyAudioProvider, } from "./providers/comfyui";
import { createHonkboxSttProvider, } from "./providers/honkbox-stt";
import {
  createHonkboxTtsProvider,
  discoverHonkboxTtsVoices,
} from "./providers/honkbox-tts";
import { createLocalAudioProvider, } from "./providers/local";
import { createOpenRouterTtsProvider, } from "./providers/openrouter-tts";
import { getAudioProvider, listAudioProviders, registerAudioProvider, } from "./types";
import type { AudioGenOutcome, AudioGenRequest, AudioProvider, } from "./types";

/** A resolved provider, or the failure to report back to the caller. */
export type ResolvedAudioProvider =
  | { ok: true; provider: AudioProvider }
  | { ok: false; error: string; status: number };

/** Endpoint from file config or env; the probe itself is read from cache. */
function honkboxEndpoint(config?: Config,): { baseUrl: string; apiKey?: string } | undefined {
  const fromConfig = config?.generation?.providers?.openaiCompatible?.find(
    (provider,) => provider.name === "honkbox",
  );

  const baseUrl = fromConfig?.baseUrl ?? process.env.HONKBOX_BASE_URL;
  if (!baseUrl) { return undefined; }
  const apiKey = fromConfig?.apiKey ?? process.env.HONKBOX_API_KEY;
  return { baseUrl, ...(apiKey ? { apiKey, } : {}), };
}

/**
 * Register every provider described by config. Call once at startup; calling
 * again re-registers the same ids, so config reloads are safe.
 * @param config - Optional; without it only "local" is registered.
 * @param honkboxProbe - Optional probe override when the caller already probed.
 * @returns The registered provider ids.
 */
export function registerAudioProviders(
  config?: Config,
  honkboxProbe?: HonkboxProbeResult,
): string[] {
  registerAudioProvider(createLocalAudioProvider(),);

  // TTS is addressed explicitly by id ("tts:openrouter"); it never wins the
  // ambient/music resolution order.
  registerAudioProvider(createOpenRouterTtsProvider(),);

  const endpoint = honkboxEndpoint(config,);
  const probe = honkboxProbe ?? (endpoint
    ? peekHonkboxCapabilities(endpoint.baseUrl, endpoint.apiKey,)
    : undefined);

  // ponytail: no cached probe or capability off registers nothing, so the
  // local/ComfyUI resolution order stays byte-identical.
  if (endpoint && probe?.ok && isHonkboxFeatureEnabled(probe, "audio_cpp",)) {
    registerAudioProvider(createHonkboxTtsProvider({ ...endpoint, probe, },),);
    // Bounded cached voices read for the picker; registration stays sync, so
    // discovery runs in the background and only successes enter the cache.
    void discoverHonkboxTtsVoices({ baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey, },);
    registerAudioProvider(createHonkboxSttProvider({ ...endpoint, probe, },),);
  }

  for (const entry of config?.generation.providers.audio ?? []) {
    if (entry.apiFamily !== "comfyui") { continue; }
    registerAudioProvider(createComfyAudioProvider({
      baseUrl: entry.baseUrl,
      workflow: entry.workflow,
      generationTimeout: entry.generationTimeout,
    },),);
  }

  return listAudioProviders();
}

/**
 * Resolve the provider for a request.
 * @param opts
 * @returns The provider, or a failure (400 unknown id / 503 none registered).
 */
export function resolveAudioProvider(opts: { provider?: string } = {},): ResolvedAudioProvider {
  if (opts.provider) {
    const provider = getAudioProvider(opts.provider,);
    if (!provider) {
      return { ok: false, error: `Unknown audio provider "${opts.provider}"`, status: 400, };
    }

    return { ok: true, provider, };
  }

  for (const id of listAudioProviders()) {
    if (id.startsWith("comfyui:",)) {
      return { ok: true, provider: getAudioProvider(id,) as AudioProvider, };
    }
  }

  const local = getAudioProvider("local",);
  if (!local) {
    return {
      ok: false,
      error: "No audio provider registered — call registerAudioProviders() at startup",
      status: 503,
    };
  }

  return { ok: true, provider: local, };
}

/**
 * Generate one audio track with the resolved provider.
 * @param opts
 * @returns The provider outcome.
 */
export async function generateAudio(opts: {
  request: AudioGenRequest;
  provider?: string;
},): Promise<AudioGenOutcome> {
  const resolved = resolveAudioProvider({ provider: opts.provider, },);
  if (!resolved.ok) { return resolved; }
  return resolved.provider.generate(opts.request,);
}
