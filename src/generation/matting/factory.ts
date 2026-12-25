// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Matting — provider factory.
 *
 * Resolves a `MattingProvider` from the `generation.matting` config section.
 * Selection is pure construction — no network here. The honkbox endpoint comes
 * from the configured provider instance (`generation.providers.openaiCompatible`
 * entry named "honkbox") or from `HONKBOX_BASE_URL`; its capability is read
 * from the shared probe cache. `auto` orders the backends honkbox → ComfyUI →
 * rembg → generic HTTP and tries them in that order at call time. Honkbox takes
 * the first slot only once a probe proves it can serve matting; until then a
 * local backend serves the call and honkbox stays the last resort, so an
 * instance nobody probed yet (an external honkbox no boot probe covers) stays
 * reachable while a configured-but-down honkbox costs no failed round trip. A
 * probe that proves honkbox CANNOT serve matting removes it from the chain.
 * ComfyUI node
 * capability is verified lazily on the first matting call (`hasMattingNodes`),
 * so an outdated ComfyUI degrades to a failed job, never to a broken cut-out.
 */
import type { Kysely, } from "kysely";
import type { Config, MattingConfig, } from "../../config/schema";
import { pickSdProvider, } from "../../config/schema";
import { ImageApiFamily, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import {
  getHonkboxCapabilities,
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
  peekHonkboxCapabilities,
} from "../../integrations/honkbox/capabilities";
import { resolveHonkboxEndpoint as resolveStoredHonkboxEndpoint, } from "../../integrations/honkbox/endpoint";
import { honkboxChatBaseUrl, } from "../../integrations/honkbox/provider-config";
import { getChildLogger, } from "../../logger";
import { ComfyUIClient, } from "../providers/comfyui";
import { createComfyMattingProvider, } from "./comfy-provider";
import { createHonkboxMattingProvider, } from "./honkbox-provider";
import {
  createHttpMattingProvider,
  createRembgMattingProvider,
} from "./providers";
import type { MattingProvider, } from "./types";

/** Config-file provider instance name that marks the honkbox endpoint. */
const HONKBOX_PROVIDER_NAME = "honkbox";

/** The honkbox endpoint a matting dispatch talks to. */
interface HonkboxEndpoint {
  /** Honkbox base URL, `/v1`-inclusive. */
  readonly baseUrl: string;
  /** Optional bearer credential. */
  readonly apiKey?: string;
}

/**
 * Pick the comfyui-family SD provider to execute matting with.
 * @param config - server config
 * @returns client factory inputs, or null when no comfy provider is set
 */
function resolveComfyClient(config: Config,): ComfyUIClient | null {
  const comfyProviders = (config.generation.providers.sd ?? []).filter(
    (provider,) => provider.apiFamily === ImageApiFamily.Comfyui,
  );

  const provider = pickSdProvider(comfyProviders, "edit",);
  if (!provider) { return null; }
  return new ComfyUIClient({
    baseUrl: provider.baseUrl,
    timeout: provider.generationTimeout,
    pollIntervalMs: 500,
  },);
}

/**
 * Resolve the honkbox endpoint: the configured provider instance first, then
 * the environment variables. The base URL is normalised to the `/v1`-inclusive
 * form the capabilities probe and the image-ops route both expect.
 * ponytail: config-only resolver; stored providers need DB threading, which
 * resolveMattingProvider* does not receive. Align to shared resolver then.
 * @param config - server config
 * @returns the endpoint, or undefined when honkbox is not configured
 */
function resolveHonkboxEndpoint(config: Config,): HonkboxEndpoint | undefined {
  const fromFile = config.generation?.providers?.openaiCompatible?.find(
    (provider,) => provider.name === HONKBOX_PROVIDER_NAME,
  );

  const baseUrl = fromFile?.baseUrl ?? process.env.HONKBOX_BASE_URL;
  if (!baseUrl) { return undefined; }

  const apiKey = fromFile?.apiKey ?? process.env.HONKBOX_API_KEY;
  return {
    baseUrl: honkboxChatBaseUrl(baseUrl,),
    ...(apiKey ? { apiKey, } : {}),
  };
}

/**
 * Whether the honkbox instance can serve matting.
 * @param probe - the shared probe outcome, if any
 * @returns true only when the probe PROVES honkbox can serve matting — an
 * instance nobody probed yet is not yet known capable
 */
function honkboxCanServeMatting(probe: HonkboxProbeResult | undefined,): boolean {
  if (!probe) { return false; }
  if (!probe.ok || !probe.supported) { return false; }
  return isHonkboxFeatureEnabled(probe, "imageOps",) &&
    probe.capabilities.imageOps?.mattingAvailable === true;
}

/**
 * Build one provider that tries the candidates in order.
 * @param candidates - the providers, most preferred first
 * @returns the single candidate, a chain over all of them, or null
 */
function chainCandidates(candidates: MattingProvider[],): MattingProvider | null {
  const [first, ...rest] = candidates;
  if (!first) { return null; }
  if (rest.length === 0) { return first; }

  let current = first;
  return {
    get name(): string {
      return current.name;
    },
    /**
     * @param buffer - the source image bytes
     * @throws {Error} when every candidate failed
     * @returns the cut-out from the first candidate that succeeded
     */
    async removeBackground(buffer: Buffer,): Promise<Buffer> {
      let lastError: unknown;
      for (const candidate of candidates) {
        try {
          const matted = await candidate.removeBackground(buffer,);
          current = candidate;
          return matted;
        } catch (error) {
          lastError = error;
          getChildLogger("generation/matting",)?.warn("matting backend failed — trying the next one", {
            provider: candidate.name,
            error: error instanceof Error ? error.message : String(error,),
          },);
        }
      }

      throw lastError instanceof Error ? lastError : new Error("matting failed",);
    },
  };
}

/**
 * Resolve a matting provider for one backend choice.
 * @param backend - explicit backend selection
 * @param matting - the matting config section
 * @param config - full server config (comfy provider lookup)
 */
function pickBackend(
  backend: MattingConfig["backend"],
  matting: MattingConfig,
  config: Config,
): MattingProvider | null {
  switch (backend) {
    case "http":
      return matting.endpoint
        ? createHttpMattingProvider({
          name: "http",
          endpoint: matting.endpoint,
          apiKey: matting.apiKey,
          timeoutMs: matting.timeoutMs,
        },)
        : null;
    case "rembg":
      return matting.endpoint
        ? createRembgMattingProvider({
          baseUrl: matting.endpoint,
          model: matting.model,
          decontaminate: matting.decontaminate,
          timeoutMs: matting.timeoutMs,
        },)
        : null;
    case "comfy": {
      const client = resolveComfyClient(config,);
      return client
        ? createComfyMattingProvider({ client, model: matting.model, },)
        : null;
    }

    default:
      return null;
  }
}

/**
 * Resolve the configured matting provider.
 * Section absent or `backend: "none"` → null (matting disabled; raw assets
 * stay usable). `backend: "honkbox"` resolves the honkbox provider. For
 * `backend: "auto"` the candidates are ordered honkbox (when it is
 * configured and the shared probe proves it can serve matting), then ComfyUI
 * (when an sd provider with apiFamily "comfyui" is configured), then the
 * rembg sidecar, then the generic HTTP endpoint; they are tried in that order
 * at call time. Without a probe honkbox is not yet known capable, so it goes
 * last — behind the local backend — instead of being dropped. An explicit
 * backend always wins.
 * @param config - server config
 * @param honkboxProbe - the honkbox probe, injectable so tests touch no globals
 * @returns {MattingProvider | null}
 */
export function resolveMattingProvider(
  config: Config,
  honkboxProbe?: HonkboxProbeResult,
): MattingProvider | null;
export function resolveMattingProvider(
  config: Config,
  honkboxProbe: HonkboxProbeResult | undefined,
  database: Kysely<DB>,
): Promise<MattingProvider | null>;
export function resolveMattingProvider(
  config: Config,
  honkboxProbe?: HonkboxProbeResult,
  database?: Kysely<DB>,
): MattingProvider | null | Promise<MattingProvider | null> {
  if (database) {
    return resolveMattingProviderAsync(config, honkboxProbe, database,);
  }

  return resolveMattingProviderSync(config, honkboxProbe,);
}

/**
 * Probe-aware variant of {@link resolveMattingProvider}: on a cold probe
 * cache with a configured honkbox endpoint and `backend: "auto"`, one
 * awaited shared-TTL probe runs at selection time, so an unprobed honkbox
 * is ordered first when it proves it can serve matting instead of staying
 * the last resort. Injected probes and explicit backends skip the probe.
 * @param config - server config
 * @param honkboxProbe - the honkbox probe, injectable so tests touch no globals
 * @returns {Promise<MattingProvider | null>}
 */
export async function resolveMattingProviderWithProbe(
  config: Config,
  honkboxProbe?: HonkboxProbeResult,
  database?: Kysely<DB>,
): Promise<MattingProvider | null> {
  const matting = config.generation.matting;
  if (honkboxProbe || !matting || matting.backend !== "auto") {
    return resolveMattingProvider(config, honkboxProbe, database as Kysely<DB>,);
  }

  const endpoint = database
    ? await resolveStoredHonkboxEndpoint({ config, database, },).then((resolved,) =>
      resolved
        ? { baseUrl: honkboxChatBaseUrl(resolved.baseUrl,), ...(resolved.apiKey ? { apiKey: resolved.apiKey, } : {}), }
        : undefined
    ).catch(() => resolveHonkboxEndpoint(config,))
    : resolveHonkboxEndpoint(config,);

  const cached = endpoint ? peekHonkboxCapabilities(endpoint.baseUrl, endpoint.apiKey,) : undefined;
  if (!endpoint || cached) { return resolveMattingProvider(config, honkboxProbe, database as Kysely<DB>,); }

  const probed = await getHonkboxCapabilities(endpoint,);
  return resolveMattingProvider(config, probed, database as Kysely<DB>,);
}

async function resolveMattingProviderAsync(
  config: Config,
  honkboxProbe?: HonkboxProbeResult,
  database?: Kysely<DB>,
): Promise<MattingProvider | null> {
  const matting = config.generation.matting;
  if (!matting || matting.backend === "none") { return null; }

  const endpoint = database
    ? await resolveStoredHonkboxEndpoint({ config, database, },).then((resolved,) =>
      resolved
        ? { baseUrl: honkboxChatBaseUrl(resolved.baseUrl,), ...(resolved.apiKey ? { apiKey: resolved.apiKey, } : {}), }
        : undefined
    ).catch(() => resolveHonkboxEndpoint(config,))
    : resolveHonkboxEndpoint(config,);

  const probe = honkboxProbe ??
    (endpoint ? peekHonkboxCapabilities(endpoint.baseUrl, endpoint.apiKey,) : undefined);

  if (matting.backend === "honkbox") {
    return endpoint
      ? createHonkboxMattingProvider({ ...endpoint, timeoutMs: matting.timeoutMs, },)
      : null;
  }

  if (matting.backend !== "auto") {
    return pickBackend(matting.backend, matting, config,);
  }

  const candidates: MattingProvider[] = [];
  const honkbox = endpoint
    ? createHonkboxMattingProvider({ ...endpoint, timeoutMs: matting.timeoutMs, },)
    : null;

  const proven = honkbox !== null && honkboxCanServeMatting(probe,);

  if (honkbox && proven) { candidates.push(honkbox,); }

  const local = pickBackend("comfy", matting, config,) ??
    (matting.model ? pickBackend("rembg", matting, config,) : null) ??
    pickBackend("http", matting, config,);

  if (local) { candidates.push(local,); }

  if (honkbox && !proven && probe === undefined) { candidates.push(honkbox,); }

  return chainCandidates(candidates,);
}

function resolveMattingProviderSync(
  config: Config,
  honkboxProbe?: HonkboxProbeResult,
): MattingProvider | null {
  const matting = config.generation.matting;
  if (!matting || matting.backend === "none") { return null; }

  const endpoint = resolveHonkboxEndpoint(config,);
  const probe = honkboxProbe ??
    (endpoint ? peekHonkboxCapabilities(endpoint.baseUrl, endpoint.apiKey,) : undefined);

  if (matting.backend === "honkbox") {
    return endpoint
      ? createHonkboxMattingProvider({ ...endpoint, timeoutMs: matting.timeoutMs, },)
      : null;
  }

  if (matting.backend !== "auto") {
    return pickBackend(matting.backend, matting, config,);
  }

  const candidates: MattingProvider[] = [];
  const honkbox = endpoint
    ? createHonkboxMattingProvider({ ...endpoint, timeoutMs: matting.timeoutMs, },)
    : null;

  const proven = honkbox !== null && honkboxCanServeMatting(probe,);

  if (honkbox && proven) { candidates.push(honkbox,); }

  const local = pickBackend("comfy", matting, config,) ??
    // rembg shares `endpoint` with the generic http provider; a bare
    // endpoint is treated as http unless a rembg model is pinned.
    (matting.model ? pickBackend("rembg", matting, config,) : null) ??
    pickBackend("http", matting, config,);

  if (local) { candidates.push(local,); }

  // No probe yet: honkbox is not known capable, so a local backend serves the
  // call first and honkbox stays the last resort — an instance nobody probed
  // (an external honkbox no boot probe covers) must stay reachable.
  if (honkbox && !proven && probe === undefined) { candidates.push(honkbox,); }

  return chainCandidates(candidates,);
}
