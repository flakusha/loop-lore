// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Audio generation engine — provider registration + request dispatch.
 *
 * Resolution order: explicit `provider` id, the first registered ComfyUI
 * provider, then the builtin "local" procedural provider (always available).
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema/config";
import type { DB, } from "../../db/schema";
import {
  getHonkboxCapabilities,
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
  peekHonkboxCapabilities,
} from "../../integrations/honkbox/capabilities";
import {
  type HonkboxEndpoint,
  resolveHonkboxEndpoint,
  resolveHonkboxEndpointSync,
} from "../../integrations/honkbox/endpoint";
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

/**
 * Register Honkbox TTS/STT when the endpoint is configured and the probe
 * enables audio.cpp. Capability off registers nothing.
 */
function registerHonkboxAudioProviders(
  endpoint: HonkboxEndpoint | undefined,
  probe: HonkboxProbeResult | undefined,
): void {
  // ponytail: no cached probe or capability off registers nothing, so the
  // local/ComfyUI resolution order stays byte-identical.
  honkboxTtsEndpoint = undefined;
  if (!endpoint || !probe?.ok || !isHonkboxFeatureEnabled(probe, "audio_cpp",)) { return; }

  honkboxTtsEndpoint = endpoint;
  registerAudioProvider(createHonkboxTtsProvider({ ...endpoint, probe, },),);
  // Bounded cached voices read for the picker; registration stays sync, so
  // discovery runs in the background and only successes enter the cache.
  void discoverHonkboxTtsVoices({ baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey, },);
  registerAudioProvider(createHonkboxSttProvider({ ...endpoint, probe, },),);
}

/** Register local/OpenRouter/ComfyUI providers (everything except honkbox). */
function registerBaseAudioProviders(config?: Config,): void {
  registerAudioProvider(createLocalAudioProvider(),);

  // TTS is addressed explicitly by id ("tts:openrouter"); it never wins the
  // ambient/music resolution order.
  registerAudioProvider(createOpenRouterTtsProvider(),);

  for (const entry of config?.generation.providers.audio ?? []) {
    if (entry.apiFamily !== "comfyui") { continue; }
    registerAudioProvider(createComfyAudioProvider({
      baseUrl: entry.baseUrl,
      workflow: entry.workflow,
      generationTimeout: entry.generationTimeout,
    },),);
  }
}

/**
 * Register every provider described by config. Call once at startup; calling
 * again re-registers the same ids, so config reloads are safe. Sync path sees
 * file/env/autoStart endpoints; stored-provider resolution needs the database
 * and is handled by {@link ensureAudioProviders}.
 * @param config - Optional; without it only "local" is registered.
 * @param honkboxProbe - Optional probe override when the caller already probed.
 * @returns The registered provider ids.
 */
/** Honkbox endpoint backing the registered TTS provider, when any. */
let honkboxTtsEndpoint: HonkboxEndpoint | undefined;

/**
 * Advertised Honkbox TTS voice ids for the chat picker, via the bounded
 * cached discovery in honkbox-tts. Fail-closed: no registered Honkbox TTS
 * provider (or unreachable discovery) yields an empty list. Failures are
 * never cached by discovery, so a later call retries.
 * @returns Voice ids in provider-advertised order.
 */
export async function listAudioTtsVoices(): Promise<readonly string[]> {
  if (!honkboxTtsEndpoint) { return []; }
  return discoverHonkboxTtsVoices({
    baseUrl: honkboxTtsEndpoint.baseUrl,
    apiKey: honkboxTtsEndpoint.apiKey,
  },);
}

export function registerAudioProviders(
  config?: Config,
  honkboxProbe?: HonkboxProbeResult,
): string[] {
  registerBaseAudioProviders(config,);

  const endpoint = resolveHonkboxEndpointSync(config,);
  const probe = honkboxProbe ?? (endpoint
    ? peekHonkboxCapabilities(endpoint.baseUrl, endpoint.apiKey,)
    : undefined);

  registerHonkboxAudioProviders(endpoint, probe,);

  return listAudioProviders();
}

/** Test seams / cache policy for {@link ensureAudioProviders}. */
export interface EnsureAudioProvidersOptions {
  readonly config?: Config;
  readonly database?: Kysely<DB>;
  /** Probe override (tests); may be sync or async. */
  readonly probe?: (endpoint: HonkboxEndpoint,) => HonkboxProbeResult | Promise<HonkboxProbeResult>;
  /** Use only an already-cached probe; never reaches the network. */
  readonly cacheOnly?: boolean;
}

/**
 * Resolve the shared endpoint (file > stored > env > autoStart), probe the
 * capabilities (cached/bounded unless overridden), and register providers.
 * Idempotent: the registry is keyed by provider id, so repeat calls replace
 * the same entries without duplicating state.
 * @param opts - config, optional database, and test seams
 * @returns The registered provider ids.
 */
export async function ensureAudioProviders(opts: EnsureAudioProvidersOptions = {},): Promise<string[]> {
  registerBaseAudioProviders(opts.config,);

  const endpoint = opts.database
    ? await resolveHonkboxEndpoint({ config: opts.config, database: opts.database, },)
    : resolveHonkboxEndpointSync(opts.config,);

  if (!endpoint) { return listAudioProviders(); }

  const probe = opts.probe
    ? await opts.probe(endpoint,)
    : opts.cacheOnly
    ? peekHonkboxCapabilities(endpoint.baseUrl, endpoint.apiKey,)
    : await getHonkboxCapabilities(endpoint,);

  registerHonkboxAudioProviders(endpoint, probe,);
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
