// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 510

/**
 * Honkbox Custom-provider wiring.
 *
 * Honkbox is reached through the EXISTING OpenAI-compatible adapters: the
 * chat turn uses `OpenAiCompatibleProvider` (`{baseUrl}/chat/completions`)
 * and the image job uses the `openai` image engine family
 * (`{baseUrl}/images/generations`). No new provider family or HTTP adapter is
 * introduced. Job observation and cancel are thin clients over the landed
 * `/v1/jobs` and `/v1/events` routes.
 *
 * GPU admission has exactly one owner: a non-empty honkbox resource ledger
 * (`queue.gpuSlots > 0`) means honkbox admits and loop-lore must not hold a
 * scheduler slot; otherwise the loop-lore scheduler owns admission. Both
 * dispatch paths assert that boundary before doing any work.
 */

import type { ImageProviderConfig, ProviderInstanceConfig, } from "../../config/schema";
import {
  generateImages,
  type ImageGenOptions,
  type ImageGenOutcome,
} from "../../generation/image-engine";
import {
  OpenAiCompatibleProvider,
} from "../../generation/providers/openai-compatible";
import {
  getProvider,
  registerProvider,
  unregisterProvider,
} from "../../generation/providers/registry";
import {
  ProviderAuthError,
  ProviderError,
} from "../../generation/providers/types";
import type {
  GenerateRequest,
  GenerateResponse,
} from "../../generation/providers/types";
import { getChildLogger, } from "../../logger";
import { asError, jsonStringifyOr, safeFetch, } from "../../utils";
import { HonkboxArtifactDeliveryUnavailableError, } from "./artifacts";
import {
  assertNoDoubleGpuAdmission,
  getHonkboxCapabilities,
  type HonkboxAdmissionDecision,
  honkboxAdmissionDecision,
  type HonkboxFeatureKey,
  honkboxPathSegment,
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
  normalizeHonkboxBaseUrl,
} from "./capabilities";
import { honkboxImageRequestBody, honkboxScopedOptions, } from "./image-request";
import {
  honkboxCustomProviderConfig,
  type HonkboxCustomProviderOptions,
  honkboxImageBaseUrl,
} from "./provider-config";
import { readHonkboxFrames, type SseEnvelope, } from "./result-ingest";

/** Lifecycle event stream, relative to the `/v1`-inclusive base URL. */
const HONKBOX_EVENTS_PATH = "/events";

/** Raised when a required honkbox capability is unavailable or degraded. */
export class HonkboxCapabilityUnavailableError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "HonkboxCapabilityUnavailableError";
  }
}

/** Raised when honkbox rejects the bearer credential (401 invalid_api_key). Never carries the key. */
export class HonkboxAuthError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "HonkboxAuthError";
  }
}

/** Raised when honkbox denies a scoped key (403 missing scope). The server names the scope; the key is never echoed. */
export class HonkboxScopeError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "HonkboxScopeError";
  }
}

/** HTTP status off a dispatch failure, or undefined when the error carries none. */
function dispatchStatus(error: unknown,): number | undefined {
  if (error instanceof ProviderError) { return error.statusCode; }
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === "number" ? status : undefined;
  }

  return undefined;
}

/** Server refusal reason off a safeFetch failure body (opt-in `includeErrorBody`).
 * @param error - the dispatch failure
 * @returns the server message, or undefined when the body carries none
 */
function serverRefusalReason(error: unknown,): string | undefined {
  if (typeof error !== "object" || error === null) { return undefined; }
  const body = (error as { body?: unknown }).body;
  if (typeof body !== "object" || body === null) { return undefined; }
  const nested = (body as { error?: unknown }).error;
  if (typeof nested !== "object" || nested === null) { return undefined; }
  const message = (nested as { message?: unknown }).message;
  return typeof message === "string" && message.length > 0 ? message : undefined;
}

/** Map a 401/403 dispatch failure to its named honkbox error; anything else passes through.
 * @param error - the dispatch failure
 * @param status - explicit HTTP status when the error itself carries none (safeFetch reports it on the result)
 * @returns the named error for 401/403, else the original
 */
function mapHonkboxDispatchError(error: unknown, status?: number,): unknown {
  if (error instanceof ProviderAuthError) {
    return new HonkboxAuthError(
      `honkbox bearer rejected (401 ${error.message}) — check the apiKey, which is never logged`,
    );
  }

  const message = serverRefusalReason(error,) ??
    (error instanceof Error ? error.message : String(error,));

  const code = status ?? dispatchStatus(error,);
  if (code === 401) {
    return new HonkboxAuthError(
      `honkbox bearer rejected (401 ${message}) — check the apiKey, which is never logged`,
    );
  }

  if (code === 403) {
    return new HonkboxScopeError(
      `honkbox missing scope (403 ${message}) — check the scoped key grants; the key is never logged`,
    );
  }

  return error;
}

/** @param probe - the probe outcome, or undefined when no setup probe ran
 * @returns the probed descriptor, or undefined for an unavailable/degraded probe
 */
function usableCapabilities(probe: HonkboxProbeResult | undefined,) {
  return probe?.ok && probe.supported ? probe.capabilities : undefined;
}

/** Guard one dispatch: no double admission, and a usable live contract.
 * @param probe - the setup probe outcome
 * @param localAdmission - whether the caller holds a loop-lore scheduler slot
 * @param required - extra capability flags this dispatch needs
 * @returns the resolved admission decision
 * @throws {HonkboxAdmissionError} on double GPU admission
 * @throws {HonkboxCapabilityUnavailableError} on missing capability
 */
function assertDispatchable(
  probe: HonkboxProbeResult | undefined,
  localAdmission: boolean,
  required: readonly HonkboxFeatureKey[],
): HonkboxAdmissionDecision {
  const capabilities = usableCapabilities(probe,);
  const decision = honkboxAdmissionDecision(capabilities,);
  assertNoDoubleGpuAdmission(decision, localAdmission,);

  if (!probe?.ok) {
    throw new HonkboxCapabilityUnavailableError(
      `honkbox capabilities unavailable: ${probe?.reason ?? "not probed"} — ${probe?.detail ?? "run setup first"}`,
    );
  }

  if (!probe.supported) {
    throw new HonkboxCapabilityUnavailableError(
      `honkbox contract degraded: ${probe.warning ?? "unsupported api_version"}`,
    );
  }

  for (const key of required) {
    if (!isHonkboxFeatureEnabled(probe, key,)) {
      throw new HonkboxCapabilityUnavailableError(`honkbox capability "${key}" is not available`,);
    }
  }

  return decision;
}

/** Shared dispatch parameters for both honkbox paths. */
export interface HonkboxDispatchOptions {
  /** Config from {@link honkboxCustomProviderConfig}. */
  readonly config: ProviderInstanceConfig;
  /** Cached/fresh probe from provider setup; absent means no live contract. */
  readonly probe?: HonkboxProbeResult;
  /** True when the caller already holds a loop-lore scheduler slot. */
  readonly localAdmission?: boolean;
  /** Resume cursor: the server replays frames after this SSE id when it can. */
  readonly since?: string;
}

/** Probe once and register the Custom provider in the global registry.
 * A mismatch or an unreachable server warns but never breaks boot — the
 * provider is still registered and dispatches fail closed via the probe.
 * @param opts - endpoint, credential, model and optional tuning
 * @returns the config, provider, probe outcome and admission decision
 */
export async function setupHonkboxCustomProvider(
  opts: HonkboxCustomProviderOptions,
): Promise<{
  config: ProviderInstanceConfig;
  provider: OpenAiCompatibleProvider;
  probe: HonkboxProbeResult;
  admission: HonkboxAdmissionDecision;
}> {
  const config = honkboxCustomProviderConfig(opts,);
  const probe = await getHonkboxCapabilities({
    baseUrl: config.baseUrl,
    ...(opts.apiKey ? { apiKey: opts.apiKey, } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs, } : {}),
  },);

  if (!probe.ok) {
    getChildLogger("integrations/honkbox",)?.warn("honkbox provider registered without live capabilities", {
      name: config.name,
      reason: probe.reason,
      detail: probe.detail,
    },);
  }

  if (probe.ok && !probe.supported) {
    getChildLogger("integrations/honkbox",)?.warn("honkbox provider registered with degraded contract", {
      name: config.name,
      warning: probe.warning,
    },);
  }

  if (getProvider(config.name,)) { unregisterProvider(config.name,); }
  const provider = new OpenAiCompatibleProvider(config,);
  registerProvider(config.name, provider,);

  return {
    config,
    provider,
    probe,
    admission: honkboxAdmissionDecision(usableCapabilities(probe,),),
  };
}

/** Complete one honkbox chat turn through the existing OpenAI-compatible
 * adapter (`{baseUrl}/chat/completions`).
 * @param opts - config, setup probe and admission state
 * @param request - the generation request (model, messages, params)
 * @returns the single chat turn response
 * @throws {HonkboxAuthError} when honkbox rejects the bearer credential (401)
 * @throws {HonkboxScopeError} when honkbox denies a scoped key (403)
 */
export async function runHonkboxChatTurn(
  opts: HonkboxDispatchOptions,
  request: GenerateRequest,
): Promise<GenerateResponse> {
  assertDispatchable(opts.probe, opts.localAdmission ?? false, [],);
  const provider = new OpenAiCompatibleProvider(opts.config,);
  try {
    return await provider.complete(request,);
  } catch (error) {
    throw mapHonkboxDispatchError(error,);
  }
}

/** Wire DTO `ImageArtifact` returned by artifact-delivery image responses. */
export interface HonkboxImageArtifact {
  readonly artifact_id: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly job_id?: string;
}

/** Outcome of an artifact-delivery image job. */
export interface HonkboxArtifactDeliveryOutcome {
  readonly ok: true;
  readonly artifacts: readonly HonkboxImageArtifact[];
  readonly bundle?: string;
  readonly job_id?: string;
}

/** Switch `runHonkboxImageJob` to artifact delivery. */
export interface HonkboxArtifactDeliveryOptions {
  /** Send `X-Honkbox-Delivery: artifact` instead of the inline b64_json default. */
  readonly artifactDelivery: boolean;
}

/** @param value - unknown JSON value
 * @returns an image artifact descriptor, or undefined when malformed
 */
function parseImageArtifact(value: unknown,): HonkboxImageArtifact | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return undefined; }
  const row = value as Record<string, unknown>;
  if (typeof row.artifact_id !== "string" || row.artifact_id.length === 0) { return undefined; }
  const jobId = typeof row.job_id === "string" && row.job_id.length > 0 ? row.job_id : undefined;
  return {
    artifact_id: row.artifact_id,
    content_type: typeof row.content_type === "string" ? row.content_type : "application/octet-stream",
    size_bytes: typeof row.size_bytes === "number" && Number.isFinite(row.size_bytes,)
      ? row.size_bytes
      : 0,
    ...(jobId ? { job_id: jobId, } : {}),
  };
}

/** Throw the named 401/403 error for a failed safeFetch result, else the generic dispatch failure.
 * @param result - the failed fetch result (status lives on the result, not the error)
 * @param message - fallback detail for non-auth dispatch failures
 * @throws {HonkboxAuthError|HonkboxScopeError|HonkboxCapabilityUnavailableError} always throws
 */
function throwHonkboxFetchError(
  result: { readonly error: unknown; readonly status?: number },
  message: string,
): never {
  const mapped = mapHonkboxDispatchError(result.error, result.status,);
  if (mapped !== result.error) { throw mapped; }
  throw new HonkboxCapabilityUnavailableError(message,);
}

/** Direct POST with the artifact-delivery header; the openai image engine only
 * decodes inline b64_json, so this path parses the artifact DTOs itself.
 * @param opts - dispatch settings
 * @param imageOpts - generation request
 * @returns artifact descriptors for the ingest path
 */
async function runHonkboxArtifactDelivery(
  opts: HonkboxDispatchOptions,
  imageOpts: ImageGenOptions,
): Promise<HonkboxArtifactDeliveryOutcome> {
  if (!usableCapabilities(opts.probe,)?.storage.dataDirPresent) {
    throw new HonkboxArtifactDeliveryUnavailableError(
      "honkbox storage.data_dir_present is false",
    );
  }

  const base = normalizeHonkboxBaseUrl(opts.config.baseUrl,);
  const apiKey = imageOpts.apiKey ?? opts.config.apiKey;
  const payload = honkboxImageRequestBody(imageOpts,);

  const result = await safeFetch<unknown>(`${base}/images/generations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Honkbox-Delivery": "artifact",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}`, } : {}),
    },
    body: jsonStringifyOr(payload,),
    timeout: opts.config.timeout,
    maxSize: Number.MAX_SAFE_INTEGER,
    handle401: false,
    includeErrorBody: true,
  },);

  if (!result.ok) {
    throwHonkboxFetchError(result, `honkbox artifact-delivery request failed: ${asError(result.error,).message}`,);
  }

  const doc = typeof result.data === "object" && result.data !== null && !Array.isArray(result.data,)
    ? result.data as Record<string, unknown>
    : {};

  const artifacts = Array.isArray(doc.artifacts,)
    ? doc.artifacts.map((entry,) => parseImageArtifact(entry,)).filter(
      (entry,): entry is HonkboxImageArtifact => entry !== undefined,
    )
    : [];

  if (artifacts.length === 0) {
    throw new HonkboxArtifactDeliveryUnavailableError(
      "honkbox artifact-delivery response carried no artifacts",
    );
  }

  const bundle = typeof doc.bundle === "string" && doc.bundle.length > 0 ? doc.bundle : undefined;
  const jobId = typeof doc.job_id === "string" && doc.job_id.length > 0 ? doc.job_id : undefined;
  return {
    ok: true,
    artifacts,
    ...(bundle ? { bundle, } : {}),
    ...(jobId ? { job_id: jobId, } : {}),
  };
}

/** Submit one honkbox image job through the existing `openai` image engine
 * (`{baseUrl}/images/generations`). `jobs` capability is required so the job
 * can be observed through `/v1/jobs`. The engine never throws on provider
 * failures: a 401/403 comes back as a failed outcome (its message names the
 * HTTP status), not a named auth error — only the artifact-delivery overload
 * below throws.
 * @param opts - config, setup probe and admission state
 * @param imageOpts - prompt, size and output format
 * @returns the image generation outcome
 */
export async function runHonkboxImageJob(
  opts: HonkboxDispatchOptions,
  imageOpts: ImageGenOptions,
): Promise<ImageGenOutcome>;
/** Artifact-delivery overload: returns descriptors instead of inline bytes. */
export async function runHonkboxImageJob(
  opts: HonkboxDispatchOptions,
  imageOpts: ImageGenOptions,
  delivery: { readonly artifactDelivery: true },
): Promise<HonkboxArtifactDeliveryOutcome>;
/** Implementation signature; the inline path keeps its original outcome type. */
export async function runHonkboxImageJob(
  opts: HonkboxDispatchOptions,
  imageOpts: ImageGenOptions,
  delivery?: HonkboxArtifactDeliveryOptions,
): Promise<ImageGenOutcome | HonkboxArtifactDeliveryOutcome> {
  const required: readonly HonkboxFeatureKey[] = delivery?.artifactDelivery
    ? ["jobs", "artifactDelivery",]
    : ["jobs",];

  assertDispatchable(opts.probe, opts.localAdmission ?? false, required,);
  if (delivery?.artifactDelivery) {
    return await runHonkboxArtifactDelivery(opts, imageOpts,);
  }

  const imageConfig: ImageProviderConfig = {
    name: opts.config.name,
    label: opts.config.label,
    baseUrl: honkboxImageBaseUrl(opts.config.baseUrl,),
    apiFamily: "openai",
    ...(opts.config.apiKey ? { apiKey: opts.config.apiKey, } : {}),
    purpose: "generate",
    defaults: {
      width: 1024,
      height: 1024,
      steps: 20,
      cfgScale: 7,
      sampler: "euler",
    },
    timeout: opts.config.timeout,
    generationTimeout: opts.config.timeout,
  };

  try {
    // The shared openai-compatible engine does not know the honkbox limits,
    // so the honkbox-scoped path applies them before the request leaves.
    return await generateImages(imageConfig, honkboxScopedOptions(imageOpts,),);
  } catch (error) {
    throw mapHonkboxDispatchError(error,);
  }
}

/** Cancel one honkbox job mid-run (`POST {baseUrl}/jobs/{id}/cancel`).
 * @param opts - config, setup probe and admission state
 * @param jobId - the job id from `/v1/jobs`
 * @returns true when the server accepted the cancel
 * @throws {HonkboxAuthError|HonkboxScopeError} on 401/403 dispatch failures
 * @throws {Error} When the job id is blank or a dot segment
 */
export async function cancelHonkboxJob(
  opts: HonkboxDispatchOptions,
  jobId: string,
): Promise<boolean> {
  assertDispatchable(opts.probe, opts.localAdmission ?? false, ["jobs",],);
  const segment = honkboxPathSegment(jobId,);
  if (!segment) {
    // hint: Logic changed on both sides. Requires understanding intent of each change.
    throw new ProviderError("honkbox job id must be one non-dot path segment", undefined, 400, false,);
  }

  const result = await safeFetch<unknown>(
    `${normalizeHonkboxBaseUrl(opts.config.baseUrl,)}/jobs/${segment}/cancel`,
    {
      method: "POST",
      handle401: false,
      includeErrorBody: true,
      ...(opts.config.apiKey
        ? { headers: { Authorization: `Bearer ${opts.config.apiKey}`, }, }
        : {}),
    },
  );

  if (!result.ok) {
    throwHonkboxFetchError(result, `honkbox job cancel failed: ${asError(result.error,).message}`,);
  }

  return true;
}

/**
 * Cancel a honkbox job when an AbortSignal fires (image-dispatch abort path:
 * the caller holds the job id and the request signal; wiring the call site
 * is the dispatch owner's half). Sync chat/embeddings surfaces have no
 * job id to cancel by and honkbox runs them to completion (proposed H5);
 * this helper covers job-based surfaces only and never throws.
 * @param opts - dispatch settings for the cancel call
 * @param jobId - the job id to cancel on abort
 * @param signal - caller cancellation signal, when one exists
 * @returns a disposer that removes the abort listener
 */
export function cancelHonkboxJobOnAbort(
  opts: HonkboxDispatchOptions,
  jobId: string,
  signal?: AbortSignal,
): () => void {
  if (!signal) { return () => undefined; }
  const fire = (): void => {
    void cancelHonkboxJob(opts, jobId,).catch(() => undefined);
  };

  if (signal.aborted) {
    fire();
    return () => undefined;
  }

  signal.addEventListener("abort", fire, { once: true, },);
  return () => signal.removeEventListener("abort", fire,);
}

/** Open the honkbox SSE lifecycle feed (`GET {baseUrl}/events`).
 * @param opts - config, setup probe and admission state
 * @param opts.since - resume cursor: the server replays frames after this SSE id
 * @returns the live response whose body streams job state
 * @throws {HonkboxAuthError|HonkboxScopeError} on 401/403 dispatch failures
 */
export async function openHonkboxEventStream(
  opts: HonkboxDispatchOptions,
): Promise<Response> {
  assertDispatchable(opts.probe, opts.localAdmission ?? false, ["events",],);

  const url = opts.since
    ? `${normalizeHonkboxBaseUrl(opts.config.baseUrl,)}${HONKBOX_EVENTS_PATH}?since=${encodeURIComponent(opts.since,)}`
    : `${normalizeHonkboxBaseUrl(opts.config.baseUrl,)}${HONKBOX_EVENTS_PATH}`;

  const result = await safeFetch<Response>(
    url,
    {
      // Stream mode never buffers the body, so the server reason is unavailable here.
      stream: true,
      handle401: false,
      ...(opts.config.apiKey || opts.since
        ? {
          headers: {
            ...(opts.config.apiKey ? { Authorization: `Bearer ${opts.config.apiKey}`, } : {}),
            ...(opts.since ? { "Last-Event-ID": opts.since, } : {}),
          },
        }
        : {}),
    },
  );

  if (!result.ok) {
    throwHonkboxFetchError(result, `honkbox events request failed: ${asError(result.error,).message}`,);
  }

  return result.data;
}

/**
 * Read honkbox SSE frames, reconnecting once (configurable) with the last
 * seen frame id as the `?since=`/`Last-Event-ID` resume cursor when the
 * stream ends prematurely. A cursor-less server simply stops — the ingest
 * snapshot reconcile remains the fallback there.
 * @param opts - dispatch settings; `opts.since` seeds the first stream
 * @param maxReconnects - reconnects allowed after a premature end (default 1)
 * @yields one SSE envelope per frame
 * @throws {HonkboxAuthError|HonkboxScopeError} on 401/403 stream failures
 */
export async function* readHonkboxFramesResuming(
  opts: HonkboxDispatchOptions,
  maxReconnects = 1,
): AsyncGenerator<SseEnvelope> {
  let since = opts.since;
  let reconnects = 0;
  for (;;) {
    const response = await openHonkboxEventStream({
      ...opts,
      ...(since ? { since, } : {}),
    },);

    for await (const envelope of readHonkboxFrames(response,)) {
      if (envelope.id) { since = envelope.id; }
      yield envelope;
    }

    if (!since || reconnects >= maxReconnects) { return; }

    reconnects += 1;
  }
}
