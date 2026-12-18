// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 880
// Measured 872 code lines (2026-12-18): one cohesive module carrying the /v1
// wire types, admission decisions, probe cache, defensive parser and the path
// segment guard; splitting it scatters a single contract across files.

/**
 * Honkbox capability registry.
 *
 * One cheap GET against the landed `GET /v1/capabilities` contract answers
 * feature flags, format limits and the resource-ledger admission knobs. The
 * result is a discriminated union so callers gate UI and dispatch on flags
 * instead of parsing error strings. `baseUrl` already includes `/v1`, so the
 * probe is `${baseUrl}/capabilities` — never `${baseUrl}/v1/capabilities`.
 *
 * Mirrors honkbox `crates/api-types/src/lib.rs::Capabilities`. Parsing is
 * defensive: an unknown major `api_version` warns and degrades (all flags
 * read false), a missing optional object counts as an absent flag, and no
 * outcome throws.
 */

import { createHash, } from "node:crypto";
import { getChildLogger, } from "../../logger";
import { asRecord, asString, safeFetch, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";

/** Native capabilities endpoint, relative to the provider base URL (`/v1` included). */
export const HONKBOX_CAPABILITIES_PATH = "/capabilities";

/** Probe deadline when the caller does not narrow it. */
export const DEFAULT_HONKBOX_PROBE_TIMEOUT_MS = 3_000;

/** Freshness bound for cached capability documents: server-side changes
 * (rotation, scope map, auth mode) re-probe transparently past this age. */
export const HONKBOX_PROBE_CACHE_TTL_MS = 300_000;

/** Wire-contract major this client understands (`"v1"`). */
export const HONKBOX_SUPPORTED_API_MAJOR = 1;

/**
 * Capability keys the feature gate understands. Keys use loop-lore names,
 * NOT a 1:1 mirror of honkbox `FeatureFlags`: `imageOps`, `tools`,
 * `recognition` (plus `nsfw`, `mesh`, `signed_urls`, `licenses`) gate on
 * presence of the same-named TOP-LEVEL honkbox sections (`image_ops`,
 * `tools`, `recognition`, … in `Capabilities`), while the rest read
 * `features.*` flags. Honkbox-only `features` keys `realtime`,
 * `moe_cache`, `kv_quant`, `spec_decoding`, `vae_clip` and `rag` are
 * deliberately NOT consumed (no loop-lore caller needs them); the parser
 * ignores them so a server advertising them still parses.
 */
export const HONKBOX_FEATURE_KEYS = [
  "vision",
  "controlnet",
  "lora",
  "video",
  "jobs",
  "events",
  "vad",
  "experimentalAshSd",
  "blender",
  "openscad",
  "artifactDelivery",
  "imageOps",
  "tools",
  "recognition",
  "decisions",
  "audio_cpp",
  "rerank",
  "python_sidecar",
  "texture_postprocess",
  "fizgig",
  "residency_control",
  "nsfw",
  "mesh",
  "signed_urls",
  "licenses",
] as const;

/** */
export type HonkboxFeatureKey = (typeof HONKBOX_FEATURE_KEYS)[number];

/** Every key in the landed Capabilities contract, flags plus descriptors. */
export type HonkboxCapabilityKey =
  | HonkboxFeatureKey
  | "formats"
  | "auth"
  | "queue"
  | "openapi"
  | "models"
  | "model_lifecycle"
  | "model_catalog_search"
  | "downloads";

/** Server identity (`Capabilities::server`). */
export interface HonkboxServerInfo {
  readonly name: string;
  readonly version: string;
}

/** Vision flag (`FeatureFlags::vision`). */
export interface HonkboxVisionFeature {
  readonly built: boolean;
  readonly models: number;
}

/** ControlNet flag (`FeatureFlags::controlnet`). */
export interface HonkboxControlNetFeature {
  readonly available: boolean;
  readonly models: number;
}

/** Compile-time audio.cpp surface (`FeatureFlags::audio_cpp`). */
export interface HonkboxAudioCppFeature {
  readonly built: boolean;
  readonly sttFamilies: readonly string[];
  readonly ttsFamilies: readonly string[];
}

/** NSFW classification surface (`Capabilities::nsfw`). */
export interface HonkboxNsfwFeature {
  readonly available: boolean;
}

/** External mesh surface (`Capabilities::mesh`). */
export interface HonkboxMeshFeature {
  readonly enabled: boolean;
}

/** Signed-URL delivery surface (`Capabilities::signed_urls`). */
export interface HonkboxSignedUrlsFeature {
  readonly enabled: boolean;
}

/** One curated license record (`Capabilities::licenses` row). */
export interface HonkboxLicenseRow {
  readonly license: string;
  readonly licenseUrl?: string;
  readonly territory?: string;
  readonly commercialTerms: string;
  readonly gated: boolean;
  readonly sourceUrl?: string;
  readonly sha256?: string;
  readonly attributionText?: string;
}

/** Machine-readable license surface (`Capabilities::licenses`). */
export interface HonkboxLicensesFeature {
  readonly rows: readonly HonkboxLicenseRow[];
}

/** All feature flags (`Capabilities::features`). */
export interface HonkboxFeatureFlags {
  readonly vision: HonkboxVisionFeature;
  readonly controlnet: HonkboxControlNetFeature;
  readonly lora: boolean;
  readonly video: boolean;
  readonly jobs: boolean;
  readonly events: boolean;
  readonly vad: boolean;
  readonly experimentalAshSd: boolean;
  readonly blender: boolean;
  readonly openscad?: boolean;
  readonly artifactDelivery: boolean;
  readonly decisions?: boolean;
  readonly audioCpp?: HonkboxAudioCppFeature;
  readonly rerank?: boolean;
  readonly pythonSidecar?: boolean;
  readonly texturePostprocess?: boolean;
  readonly fizgig?: boolean;
  readonly residencyControl?: boolean;
}

/** One writable container (`Formats::write`). */
export interface HonkboxOutputFormat {
  readonly format: string;
  readonly compression: boolean;
}

/** Size/quality limits (`Formats::limits`). */
export interface HonkboxFormatLimits {
  readonly outputCompression: { readonly min: number; readonly max: number; readonly appliesTo: string };
  readonly bodyBytes: number;
}

/** Image containers and limits (`Capabilities::formats`). */
export interface HonkboxFormats {
  readonly read: readonly string[];
  readonly write: readonly HonkboxOutputFormat[];
  readonly limits: HonkboxFormatLimits;
}

/** Enforced bounds for typed OpenSCAD prop jobs. */
export interface HonkboxOpenScadLimits {
  readonly maxOutputBytes: number;
  readonly defaultTimeoutSecs: number;
  readonly maxTimeoutSecs: number;
  readonly minDimensionMm: number;
  readonly maxDimensionMm: number;
  readonly minSegments: number;
  readonly maxSegments: number;
}
/** Auth mode (`Capabilities::auth`); the key value is never exposed. */
export interface HonkboxAuth {
  readonly mode: string;
}

/** Scoped-credential surface (`Capabilities::scopes`): whether scoped keys are
 * enabled and which scoped consumers exist, by key env-var NAME (never
 * values). Absent on older servers, which only know the single legacy key. */
export interface HonkboxScopes {
  readonly enabled: boolean;
  readonly consumers: readonly string[];
}

/** One per-kind admission queue row (`QueueCapabilities::kinds`). */
export interface HonkboxQueueKind {
  readonly kind: string;
  readonly queueCap: number;
  readonly ttlSecs: number;
}

/** Resource-ledger admission knobs (`Capabilities::queue`). */
export interface HonkboxQueue {
  readonly gpuSlots: number;
  readonly queueWaitSecs: number;
  readonly retryAfterSecs: number;
  readonly kinds: readonly HonkboxQueueKind[];
}

/** Download-acquisition surface (`Capabilities::model_lifecycle::downloads`).
 * `providers` names only the byte-acquisition routes the running server
 * actually advertises (e.g. `"hf"`/`"direct"`); planned providers such as
 * Civitai must never appear here merely because an enum variant exists. */
export interface HonkboxModelLifecycleDownloads {
  readonly dryRun: boolean;
  readonly resume: boolean;
  readonly cancel: boolean;
  readonly providers: readonly string[];
}

/** Local sharing/export surface (`Capabilities::model_lifecycle::sharing`).
 * Empty `methods`/`consumers` means the running server has no export writer
 * and advertises no sharing; loop-lore must not invent an export path. */
export interface HonkboxModelLifecycleSharing {
  readonly dryRun: boolean;
  readonly methods: readonly string[];
  readonly consumers: readonly string[];
}

/** Remote catalog search surface (`Capabilities::model_catalog_search`):
 * the provider sources this server can actually query (e.g. `"hf"`).
 * Absent on older servers; loop-lore gates search on a non-empty list. */
export interface HonkboxModelCatalogSearchCapability {
  readonly sources: readonly string[];
}

/** Top-level `Capabilities.downloads` (real server advertises this as a sibling
 * of `model_lifecycle`, not nested inside it). Provider rows carry the
 * advertised `implemented` flag plus optional integrity/resume facts; the
 * roster is dynamic (new providers appear without a client change), so
 * callers must gate on the rows, never a hardcoded provider list. */
export interface HonkboxDownloadsCapability {
  readonly providers: readonly {
    readonly provider: string;
    readonly implemented: boolean;
    readonly integrity?: string;
    readonly resume?: boolean;
    readonly rateLimitPolicy?: string;
  }[];
}

/** Server-side model lifecycle (`Capabilities::model_lifecycle`, PLAN H1):
 * per-operation advertisement derived from the running server routes/policy,
 * not one global boolean. Absent on older servers, which only know the
 * legacy `models` path. All fields parse defensively (absent/non-boolean is
 * false, absent/non-array is empty); unknown additive fields are ignored. */
export interface HonkboxModelLifecycle {
  readonly refresh: boolean;
  readonly delete: boolean;
  readonly unload: boolean;
  readonly fit: boolean;
  readonly downloads: HonkboxModelLifecycleDownloads;
  readonly sharing: HonkboxModelLifecycleSharing;
}

/** Parsed, non-secret honkbox capabilities descriptor. */
export interface HonkboxCapabilities {
  readonly apiVersion: string;
  readonly server: HonkboxServerInfo;
  readonly features: HonkboxFeatureFlags;
  readonly openscadLimits?: HonkboxOpenScadLimits;
  readonly formats: HonkboxFormats;
  readonly auth: HonkboxAuth;
  readonly scopes?: HonkboxScopes;
  readonly queue: HonkboxQueue;
  readonly modelLifecycle?: HonkboxModelLifecycle;
  readonly downloads?: HonkboxDownloadsCapability;
  readonly modelCatalogSearch?: HonkboxModelCatalogSearchCapability;
  /** Image-ops descriptor; `mattingAvailable` mirrors the sidecar liveness flag. */
  readonly imageOps?: { readonly ops: readonly string[]; readonly mattingAvailable: boolean };
  readonly tools?: {
    readonly toolChoiceHonored: readonly string[];
    readonly toolChoiceClamped: readonly string[];
    readonly toolChoiceNamedFunctionClamped: boolean;
    readonly parallelToolCalls: boolean;
  };
  readonly recognition?: { readonly barcode: boolean; readonly ocr: boolean };
  readonly nsfw?: HonkboxNsfwFeature;
  readonly mesh?: HonkboxMeshFeature;
  readonly signedUrls?: HonkboxSignedUrlsFeature;
  readonly licenses?: HonkboxLicensesFeature;
  readonly externalTools?: {
    readonly tools: readonly {
      readonly id: string;
      readonly version?: string;
      readonly capabilities: readonly string[];
      readonly devices: readonly string[];
      readonly available: boolean;
      readonly unavailable?: string;
    }[];
  };
  readonly storage: { readonly dataDirPresent: boolean };
  readonly openapi: string;
  readonly models: string;
}

/** Why a probe concluded the server is not usable. */
export type HonkboxProbeReason =
  | "invalid-base-url"
  | "unreachable"
  | "http-error"
  | "malformed-response";

/** A server that answered with a usable capabilities document. */
export interface HonkboxProbeSuccess {
  readonly ok: true;
  readonly capabilities: HonkboxCapabilities;
  /** False on an unknown major `api_version` — flags degrade to absent. */
  readonly supported: boolean;
  readonly warning?: string;
  readonly latencyMs: number;
  /** True when served from the cache (no new probe). */
  readonly cached?: boolean;
}

/** A server that could not be probed, with a structured reason. */
export interface HonkboxProbeFailure {
  readonly ok: false;
  readonly reason: HonkboxProbeReason;
  readonly detail: string;
  readonly httpStatus?: number;
}

/** Probe outcome for one honkbox instance. */
export type HonkboxProbeResult = HonkboxProbeSuccess | HonkboxProbeFailure;

/** Options for {@link probeHonkboxCapabilities}. */
export interface ProbeHonkboxOptions {
  /** Provider base URL including `/v1` (trailing slashes tolerated). */
  readonly baseUrl: string;
  /** Bearer credential for the probe (same layer as every other route). */
  readonly apiKey?: string;
  /** Probe deadline in ms (default {@link DEFAULT_HONKBOX_PROBE_TIMEOUT_MS}). */
  readonly timeoutMs?: number;
}

/** Options for {@link getHonkboxCapabilities}. */
export interface GetHonkboxCapabilitiesOptions extends ProbeHonkboxOptions {
  /** Force a fresh probe instead of reusing a cached descriptor. */
  readonly refresh?: boolean;
  /** Entry max age in ms (default {@link HONKBOX_PROBE_CACHE_TTL_MS}). */
  readonly maxAgeMs?: number;
}

/** Who admits GPU work for a honkbox dispatch — exactly one side, never both. */
export type HonkboxAdmissionOwner = "honkbox" | "loop-lore";

/** */
export interface HonkboxAdmissionDecision {
  readonly owner: HonkboxAdmissionOwner;
  /** True when loop-lore must NOT take its own scheduler/GPU slot. */
  readonly localAdmissionDenied: boolean;
  readonly gpuSlots: number;
}

/** Raised when both sides would admit the same GPU workload. */
export class HonkboxAdmissionError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "HonkboxAdmissionError";
  }
}

/** Rule: a non-empty resource ledger (`queue.gpuSlots > 0`) means honkbox
 * owns GPU admission; otherwise the loop-lore scheduler owns it. Never both.
 * @param capabilities - the probed descriptor, or undefined when unavailable
 * @returns the single owner and whether local admission is denied
 */
export function honkboxAdmissionDecision(
  capabilities: HonkboxCapabilities | undefined,
): HonkboxAdmissionDecision {
  const gpuSlots = capabilities?.queue.gpuSlots ?? 0;
  if (gpuSlots > 0) {
    return { owner: "honkbox", localAdmissionDenied: true, gpuSlots, };
  }

  return { owner: "loop-lore", localAdmissionDenied: false, gpuSlots: 0, };
}

/** Reject a dispatch that would double-admit a GPU workload.
 * @param decision - the resolved admission owner
 * @param localAdmission - whether the caller already holds a loop-lore slot
 * @throws {HonkboxAdmissionError} when honkbox owns admission and a local slot is held
 * @returns {void}
 */
export function assertNoDoubleGpuAdmission(
  decision: HonkboxAdmissionDecision,
  localAdmission: boolean,
): void {
  if (decision.localAdmissionDenied && localAdmission) {
    throw new HonkboxAdmissionError(
      "honkbox ledger owns GPU admission; the loop-lore scheduler must not admit this dispatch",
    );
  }
}

/** Upper bound on probed queue waits (5 minutes, the local video ceiling).
 * Out-of-range telemetry degrades instead of becoming an unbounded wait. */
export const HONKBOX_QUEUE_WAIT_CAP_MS = 300_000;

/** Queue-driven action for one dispatch. */
export type HonkboxQueueAction = "admit" | "wait" | "deny";

/** Named cause of a queue action. */
export type HonkboxQueueReason =
  | "no-telemetry"
  | "invalid-telemetry"
  | "no-gpu-ledger"
  | "slots-available"
  | "queue-wait"
  | "retry-after";

/** Pure backpressure verdict over already-parsed queue fields. */
export interface HonkboxQueueDecision {
  readonly action: HonkboxQueueAction;
  readonly reason: HonkboxQueueReason;
  readonly waitMs: number;
  readonly retryAfterMs: number;
}

/**
 * Translate a probed queue ledger into an admit/wait/deny verdict. Pure: no
 * probe, no clock and no state. Missing telemetry admits — only a live GPU
 * ledger with an explicit wait/retry signal applies backpressure.
 * @param capabilities - probed descriptor, or undefined when unavailable
 * @returns the action, named reason and bounded wait/retry durations in ms
 */
export function honkboxQueueDecision(
  capabilities: HonkboxCapabilities | undefined,
): HonkboxQueueDecision {
  const admit = (reason: HonkboxQueueReason,): HonkboxQueueDecision => ({
    action: "admit",
    reason,
    waitMs: 0,
    retryAfterMs: 0,
  });

  const queue = capabilities?.queue;
  if (!queue) { return admit("no-telemetry",); }

  const { gpuSlots, queueWaitSecs, retryAfterSecs, } = queue;
  if ([gpuSlots, queueWaitSecs, retryAfterSecs,].some((value,) => !Number.isFinite(value,) || value < 0)) {
    return admit("invalid-telemetry",);
  }

  if (gpuSlots <= 0) { return admit("no-gpu-ledger",); }

  const retryAfterMs = Math.min(retryAfterSecs * 1_000, HONKBOX_QUEUE_WAIT_CAP_MS,);
  if (retryAfterMs > 0) {
    return { action: "deny", reason: "retry-after", waitMs: 0, retryAfterMs, };
  }

  const waitMs = Math.min(queueWaitSecs * 1_000, HONKBOX_QUEUE_WAIT_CAP_MS,);
  if (waitMs > 0) {
    return { action: "wait", reason: "queue-wait", waitMs, retryAfterMs: 0, };
  }

  return admit("slots-available",);
}

/** @param baseUrl - raw provider base URL
 * @returns the normalized `/v1`-inclusive base URL, or "" when blank
 */
export function normalizeHonkboxBaseUrl(baseUrl: string,): string {
  return baseUrl.trim().replace(/\/+$/, "",);
}

/** Encode one URL path segment for an upstream honkbox request. Dot segments
 * are rejected: `encodeURIComponent("..")` stays `..`, which a server or proxy
 * can normalize into a different endpoint.
 * @param value - raw segment text
 * @returns the encoded segment, or undefined when blank or a dot segment */
export function honkboxPathSegment(value: string,): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") { return undefined; }

  return encodeURIComponent(trimmed,);
}

/** Cache key: base URL plus a credential fingerprint (never the raw key).
 * @param baseUrl - provider base URL
 * @param apiKey - optional bearer credential
 * @returns the cache key
 */
export function honkboxCacheKey(baseUrl: string, apiKey?: string,): string {
  const fingerprint = apiKey
    ? createHash("sha256",).update(apiKey,).digest("hex",).slice(0, 16,)
    : "anonymous";

  return `${normalizeHonkboxBaseUrl(baseUrl,)}\u0000${fingerprint}`;
}

interface CachedEntry {
  readonly capabilities: HonkboxCapabilities;
  readonly supported: boolean;
  readonly warning?: string;
  readonly probedAt: number;
}

const cache = new Map<string, CachedEntry>();

/** Maximum live entries kept in the capability cache; oldest (by probe time) evicted. */
export const HONKBOX_CAPABILITIES_CACHE_MAX_ENTRIES = 64;

/** Evict expired entries, then trim to the cap by oldest probe time. */
function pruneHonkboxCapabilitiesCache(now: number = Date.now(),): void {
  for (const [key, entry,] of cache) {
    if (now - entry.probedAt >= HONKBOX_PROBE_CACHE_TTL_MS) {
      cache.delete(key,);
    }
  }
  while (cache.size >= HONKBOX_CAPABILITIES_CACHE_MAX_ENTRIES && cache.size > 0) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) { break; }
    cache.delete(oldestKey,);
  }
}
/** Clear the process-wide capability cache (tests and provider rebuilds).
 * @returns {void}
 */
export function clearHonkboxCapabilitiesCache(): void {
  cache.clear();
}

/** Return the cached descriptor for a base URL/credential pair, if any.
 * @param baseUrl - provider base URL
 * @param apiKey - optional bearer credential
 * @returns the cached probe success, or undefined
 */
export function peekHonkboxCapabilities(
  baseUrl: string,
  apiKey?: string,
  maxAgeMs: number = HONKBOX_PROBE_CACHE_TTL_MS,
): HonkboxProbeSuccess | undefined {
  const key = honkboxCacheKey(baseUrl, apiKey,);
  const hit = cache.get(key,);
  if (!hit) { return undefined; }
  if (Date.now() - hit.probedAt >= maxAgeMs) {
    cache.delete(key,);
    return undefined;
  }
  return {
    ok: true,
    capabilities: hit.capabilities,
    supported: hit.supported,
    ...(hit.warning ? { warning: hit.warning, } : {}),
    latencyMs: 0,
    cached: true,
  };
}

/**
 * Probe one honkbox instance's capabilities endpoint. Never throws — every
 * transport, HTTP, parse and version outcome maps onto {@link HonkboxProbeResult}.
 * @param opts - base URL, optional bearer key and deadline
 * @returns the probe outcome
 */
export async function probeHonkboxCapabilities(
  opts: ProbeHonkboxOptions,
): Promise<HonkboxProbeResult> {
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  if (!base) {
    return { ok: false, reason: "invalid-base-url", detail: "baseUrl must not be blank", };
  }

  const url = `${base}${HONKBOX_CAPABILITIES_PATH}`;
  const start = Date.now();
  const result = await safeFetch<unknown>(url, {
    timeout: opts.timeoutMs ?? DEFAULT_HONKBOX_PROBE_TIMEOUT_MS,
    handle401: false,
    ...(opts.apiKey
      ? { headers: { Authorization: `Bearer ${opts.apiKey}`, }, }
      : {}),
  },);

  if (!result.ok) {
    if (result.status === undefined) {
      return { ok: false, reason: "unreachable", detail: result.error.message, };
    }

    if (result.status < 200 || result.status >= 300) {
      return {
        ok: false,
        reason: "http-error",
        detail: `capabilities request answered HTTP ${String(result.status,)}: ${result.error.message}`,
        httpStatus: result.status,
      };
    }

    return {
      ok: false,
      reason: "malformed-response",
      detail: result.error.message,
      httpStatus: result.status,
    };
  }

  const parsed = parseHonkboxCapabilities(result.data,);
  if (!parsed.ok) {
    return {
      ok: false,
      reason: "malformed-response",
      detail: parsed.error,
      httpStatus: result.status,
    };
  }

  const capabilities = parsed.capabilities;
  const major = parseIntOr(capabilities.apiVersion.replace(/^v/, "",), Number.NaN,);
  if (!Number.isFinite(major,) || major !== HONKBOX_SUPPORTED_API_MAJOR) {
    const warning = `unsupported honkbox api_version "${capabilities.apiVersion}" (expected major ${
      String(HONKBOX_SUPPORTED_API_MAJOR,)
    })`;

    getChildLogger("integrations/honkbox",)?.warn(warning, { url, },);
    return {
      ok: true,
      capabilities,
      supported: false,
      warning,
      latencyMs: Date.now() - start,
    };
  }

  getChildLogger("integrations/honkbox",)?.info("honkbox capabilities probed", {
    url,
    apiVersion: capabilities.apiVersion,
    serverVersion: capabilities.server.version,
    gpuSlots: capabilities.queue.gpuSlots,
  },);

  return { ok: true, capabilities, supported: true, latencyMs: Date.now() - start, };
}

/**
 * Cached probe: one GET per setup, another on explicit refresh or a stale
 * entry. A failed refresh drops the stale entry so the next call re-probes.
 * @param opts - base URL, credential, deadline, `refresh` and `maxAgeMs`
 * @returns the probe outcome (cached successes carry `cached: true`)
 */
export async function getHonkboxCapabilities(
  opts: GetHonkboxCapabilitiesOptions,
): Promise<HonkboxProbeResult> {
  const key = honkboxCacheKey(opts.baseUrl, opts.apiKey,);
  if (!opts.refresh) {
    const hit = peekHonkboxCapabilities(opts.baseUrl, opts.apiKey,);
    const entry = cache.get(key,);
    const maxAge = opts.maxAgeMs ?? HONKBOX_PROBE_CACHE_TTL_MS;
    if (hit && entry && Date.now() - entry.probedAt < maxAge) { return hit; }
  }

  const probed = await probeHonkboxCapabilities(opts,);
  if (probed.ok) {
    pruneHonkboxCapabilitiesCache();
    cache.set(key, {
      capabilities: probed.capabilities,
      supported: probed.supported,
      ...(probed.warning ? { warning: probed.warning, } : {}),
      probedAt: Date.now(),
    },);
    pruneHonkboxCapabilitiesCache();
  } else {
    cache.delete(key,);
  }

  return probed;
}

/** Force a fresh probe of one honkbox instance.
 * @param opts - base URL, credential and optional deadline
 * @returns the probe outcome
 */
export async function refreshHonkboxCapabilities(
  opts: ProbeHonkboxOptions,
): Promise<HonkboxProbeResult> {
  return await getHonkboxCapabilities({ ...opts, refresh: true, },);
}

/**
 * Feature gate: false for an unreachable/unsupported server or an absent
 * flag. Object-valued optional sections (`imageOps`, `tools`, `recognition`,
 * `audioCpp`, `nsfw`, `mesh`, `signedUrls`, `licenses`) count as present
 * only when the probe actually advertised them; `nsfw`, `mesh` and
 * `signedUrls` additionally require their inner `available`/`enabled` flag.
 * @param result - the cached or fresh probe outcome
 * @param key - the capability key to test
 * @returns whether the capability is enabled
 */
export function isHonkboxFeatureEnabled(
  result: HonkboxProbeResult | undefined,
  key: HonkboxFeatureKey,
): boolean {
  if (!result?.ok || !result.supported) { return false; }
  const { capabilities, } = result;
  switch (key) {
    case "vision":
      return capabilities.features.vision.built;
    case "controlnet":
      return capabilities.features.controlnet.available;
    case "imageOps":
      return capabilities.imageOps !== undefined;
    case "tools":
      return capabilities.tools !== undefined;
    case "recognition":
      return capabilities.recognition !== undefined;
    case "lora":
      return capabilities.features.lora;
    case "video":
      return capabilities.features.video;
    case "decisions":
      return capabilities.features.decisions === true;
    case "audio_cpp":
      return capabilities.features.audioCpp?.built === true;
    case "jobs":
      return capabilities.features.jobs;
    case "events":
      return capabilities.features.events;
    case "vad":
      return capabilities.features.vad;
    case "experimentalAshSd":
      return capabilities.features.experimentalAshSd;
    case "blender":
      return capabilities.features.blender;
    case "artifactDelivery":
      return capabilities.features.artifactDelivery;
    case "openscad":
      return capabilities.features.openscad === true;
    case "rerank":
      return capabilities.features.rerank === true;
    case "python_sidecar":
      return capabilities.features.pythonSidecar === true;
    case "texture_postprocess":
      return capabilities.features.texturePostprocess === true;
    case "fizgig":
      return capabilities.features.fizgig === true;
    case "residency_control":
      return capabilities.features.residencyControl === true;
    case "nsfw":
      return capabilities.nsfw?.available === true;
    case "mesh":
      return capabilities.mesh?.enabled === true;
    case "signed_urls":
      return capabilities.signedUrls?.enabled === true;
    case "licenses":
      return capabilities.licenses !== undefined;
  }
}

/** External-tool gate: usable supported probe, available tool, matching id
 * and exact capability when supplied. Never throws.
 * @param probe - cached or fresh probe outcome
 * @param toolId - external tool id (e.g. `"blender"`)
 * @param capability - optional exact capability the tool must advertise
 * @returns whether the tool is available
 */
export function isHonkboxExternalToolAvailable(
  probe: HonkboxProbeResult | undefined,
  toolId: string,
  capability?: string,
): boolean {
  if (!probe?.ok || !probe.supported) { return false; }
  try {
    const tools = probe.capabilities.externalTools?.tools ?? [];
    return tools.some((tool,) =>
      tool.available === true &&
      tool.id === toolId &&
      (capability === undefined || tool.capabilities.includes(capability,))
    );
  } catch {
    return false;
  }
}

/**
 * Defensively parse a capabilities document. Every section defaults to an
 * empty/zero shape; only a non-object body or a missing `api_version` fails.
 * @param data - parsed JSON body of `GET {baseUrl}/capabilities`
 * @returns the descriptor or a parse error
 */
export function parseHonkboxCapabilities(
  data: unknown,
): { ok: true; capabilities: HonkboxCapabilities } | { ok: false; error: string } {
  if (typeof data !== "object" || data === null || Array.isArray(data,)) {
    return { ok: false, error: "capabilities response is not a JSON object", };
  }

  const doc = data as Record<string, unknown>;
  const apiVersion = asString(doc.api_version,);
  if (!apiVersion) {
    return { ok: false, error: "capabilities response has no api_version", };
  }

  const server = asRecord(doc.server,);
  const features = asRecord(doc.features,);
  const formats = asRecord(doc.formats,);
  const limits = asRecord(formats?.limits,);
  const compression = asRecord(limits?.output_compression,);
  const auth = asRecord(doc.auth,);
  const queue = asRecord(doc.queue,);
  const vision = asRecord(features?.vision,);
  const controlnet = asRecord(features?.controlnet,);
  const audioCpp = asRecord(features?.audio_cpp,);
  const imageOps = asRecord(doc.image_ops,);
  const openscadLimits = asRecord(doc.openscad_limits,);
  const tools = asRecord(doc.tools,);
  const recognition = asRecord(doc.recognition,);
  const externalTools = asRecord(doc.external_tools,);
  const storage = asRecord(doc.storage,);
  const scopes = asRecord(doc.scopes,);
  const nsfw = asRecord(doc.nsfw,);
  const mesh = asRecord(doc.mesh,);
  const signedUrls = asRecord(doc.signed_urls,);
  const licenses = asRecord(doc.licenses,);
  const modelLifecycle = asRecord(doc.model_lifecycle,);
  const lifecycleDownloads = asRecord(modelLifecycle?.downloads,);
  const lifecycleSharing = asRecord(modelLifecycle?.sharing,);
  const downloads = asRecord(doc.downloads,);
  const modelCatalogSearch = asRecord(doc.model_catalog_search,);

  return {
    ok: true,
    capabilities: {
      apiVersion,
      server: {
        name: asString(server?.name,) ?? "honkbox",
        version: asString(server?.version,) ?? "",
      },
      features: {
        vision: {
          built: asBool(vision?.built,),
          models: asNumber(vision?.models,),
        },
        controlnet: {
          available: asBool(controlnet?.available,),
          models: asNumber(controlnet?.models,),
        },
        lora: asBool(features?.lora,),
        video: asBool(features?.video,),
        decisions: asBool(features?.decisions,),
        ...(audioCpp
          ? {
            audioCpp: {
              built: asBool(audioCpp.built,),
              sttFamilies: asStringArray(audioCpp.stt_families,),
              ttsFamilies: asStringArray(audioCpp.tts_families,),
            },
          }
          : {}),
        jobs: asBool(features?.jobs,),
        events: asBool(features?.events,),
        vad: asBool(features?.vad,),
        experimentalAshSd: asBool(features?.experimental_ash_sd,),
        blender: asBool(features?.blender,),
        openscad: asBool(features?.openscad,),
        artifactDelivery: asBool(features?.artifact_delivery,),
        rerank: asBool(features?.rerank,),
        pythonSidecar: asBool(features?.python_sidecar,),
        texturePostprocess: asBool(features?.texture_postprocess,),
        fizgig: asBool(features?.fizgig,),
        residencyControl: asBool(features?.residency_control,),
      },
      formats: {
        read: asStringArray(formats?.read,),
        write: asRecordArray(formats?.write,).map((row,) => ({
          format: asString(row.format,) ?? "",
          compression: asBool(row.compression,),
        })),
        limits: {
          outputCompression: {
            min: asNumber(compression?.min,),
            max: asNumber(compression?.max,),
            appliesTo: asString(compression?.applies_to,) ?? "",
          },
          bodyBytes: asNumber(limits?.body_bytes,),
        },
      },
      auth: { mode: asString(auth?.mode,) ?? "none", },
      ...(openscadLimits
        ? {
          openscadLimits: {
            maxOutputBytes: asNumber(openscadLimits.max_output_bytes,),
            defaultTimeoutSecs: asNumber(openscadLimits.default_timeout_secs,),
            maxTimeoutSecs: asNumber(openscadLimits.max_timeout_secs,),
            minDimensionMm: asNumber(openscadLimits.min_dimension_mm,),
            maxDimensionMm: asNumber(openscadLimits.max_dimension_mm,),
            minSegments: asNumber(openscadLimits.min_segments,),
            maxSegments: asNumber(openscadLimits.max_segments,),
          },
        }
        : {}),
      ...(scopes
        ? {
          scopes: {
            enabled: asBool(scopes.enabled,),
            consumers: asStringArray(scopes.scopes,),
          },
        }
        : {}),
      queue: {
        gpuSlots: asNumber(queue?.gpu_slots,),
        queueWaitSecs: asNumber(queue?.queue_wait_secs,),
        retryAfterSecs: asNumber(queue?.retry_after_secs,),
        kinds: asRecordArray(queue?.kinds,).map((row,) => ({
          kind: asString(row.kind,) ?? "",
          queueCap: asNumber(row.queue_cap,),
          ttlSecs: asNumber(row.ttl_secs,),
        })),
      },
      ...(imageOps
        ? {
          imageOps: {
            ops: asStringArray(imageOps.ops,),
            mattingAvailable: asBool(imageOps.matting_available,),
          },
        }
        : {}),
      ...(tools
        ? {
          tools: {
            toolChoiceHonored: asStringArray(tools.tool_choice_honored,),
            toolChoiceClamped: asStringArray(tools.tool_choice_clamped,),
            toolChoiceNamedFunctionClamped: asBool(tools.tool_choice_named_function_clamped,),
            parallelToolCalls: asBool(tools.parallel_tool_calls,),
          },
        }
        : {}),
      ...(recognition
        ? {
          recognition: {
            barcode: asBool(recognition.barcode,),
            ocr: asBool(recognition.ocr,),
          },
        }
        : {}),
      ...(nsfw
        ? {
          nsfw: { available: asBool(nsfw.available,), },
        }
        : {}),
      ...(mesh
        ? {
          mesh: { enabled: asBool(mesh.enabled,), },
        }
        : {}),
      ...(signedUrls
        ? {
          signedUrls: { enabled: asBool(signedUrls.enabled,), },
        }
        : {}),
      ...(licenses
        ? {
          licenses: {
            rows: asRecordArray(licenses.rows,).map((row,) => {
              const licenseUrl = asString(row.license_url,);
              const territory = asString(row.territory,);
              const sourceUrl = asString(row.source_url,);
              const sha256 = asString(row.sha256,);
              const attributionText = asString(row.attribution_text,);
              return {
                license: asString(row.license,) ?? "",
                ...(licenseUrl ? { licenseUrl, } : {}),
                ...(territory ? { territory, } : {}),
                commercialTerms: asString(row.commercial_terms,) ?? "",
                gated: asBool(row.gated,),
                ...(sourceUrl ? { sourceUrl, } : {}),
                ...(sha256 ? { sha256, } : {}),
                ...(attributionText ? { attributionText, } : {}),
              };
            },),
          },
        }
        : {}),
      ...(modelLifecycle
        ? {
          modelLifecycle: {
            refresh: asBool(modelLifecycle.refresh,),
            delete: asBool(modelLifecycle.delete,),
            unload: asBool(modelLifecycle.unload,),
            fit: asBool(modelLifecycle.fit,),
            downloads: {
              dryRun: asBool(lifecycleDownloads?.dry_run,),
              resume: asBool(lifecycleDownloads?.resume,),
              cancel: asBool(lifecycleDownloads?.cancel,),
              providers: asStringArray(lifecycleDownloads?.providers,),
            },
            sharing: {
              dryRun: asBool(lifecycleSharing?.dry_run,),
              methods: asStringArray(lifecycleSharing?.methods,),
              consumers: asStringArray(lifecycleSharing?.consumers,),
            },
          },
        }
        : {}),
      ...(downloads
        ? {
          downloads: {
            providers: asRecordArray(downloads.providers,).map((row,) => {
              const integrity = asString(row.integrity,);
              const rateLimitPolicy = asString(row.rate_limit_policy,);
              return {
                provider: asString(row.provider,) ?? "",
                implemented: asBool(row.implemented,),
                ...(integrity ? { integrity, } : {}),
                ...(row.resume === true || row.resume === false ? { resume: row.resume, } : {}),
                ...(rateLimitPolicy ? { rateLimitPolicy, } : {}),
              };
            },).filter((row,) => row.provider.length > 0),
          },
        }
        : {}),
      ...(modelCatalogSearch
        ? {
          modelCatalogSearch: {
            sources: asStringArray(modelCatalogSearch.sources,),
          },
        }
        : {}),
      ...(externalTools
        ? {
          externalTools: {
            tools: asRecordArray(externalTools.tools,).map((row,) => {
              const version = asString(row.version,);
              const unavailable = asString(row.unavailable,);
              return {
                id: asString(row.id,) ?? "",
                ...(version ? { version, } : {}),
                capabilities: asStringArray(row.capabilities,),
                devices: asStringArray(row.devices,),
                available: asBool(row.available,),
                ...(unavailable ? { unavailable, } : {}),
              };
            },),
          },
        }
        : {}),
      storage: { dataDirPresent: asBool(storage?.data_dir_present,), },
      openapi: asString(doc.openapi,) ?? "",
      models: asString(doc.models,) ?? "",
    },
  };
}

/** @param value - unknown JSON value
 * @returns a boolean (absent/non-boolean is false)
 */
function asBool(value: unknown,): boolean {
  return value === true;
}

/** @param value - unknown JSON value
 * @returns a finite number (absent/non-number is 0)
 */
function asNumber(value: unknown,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : 0;
}

/** @param value - unknown JSON value
 * @returns an array of non-empty strings
 */
function asStringArray(value: unknown,): string[] {
  if (!Array.isArray(value,)) { return []; }
  const out: string[] = [];
  for (const entry of value) {
    const text = asString(entry,);
    if (text) { out.push(text,); }
  }

  return out;
}

/** @param value - unknown JSON value
 * @returns an array of object views
 */
function asRecordArray(value: unknown,): Record<string, unknown>[] {
  if (!Array.isArray(value,)) { return []; }
  const out: Record<string, unknown>[] = [];
  for (const entry of value) {
    const obj = asRecord(entry,);
    if (obj) { out.push(obj,); }
  }

  return out;
}
