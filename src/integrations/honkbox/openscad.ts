// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400
/** Closed, typed OpenSCAD prop-job client for honkbox. */

import { jsonStringifyOr, safeFetch, } from "../../utils";
import {
  type HonkboxOpenScadLimits,
  type HonkboxProbeResult,
  isHonkboxExternalToolAvailable,
  isHonkboxFeatureEnabled,
  normalizeHonkboxBaseUrl,
} from "./capabilities";
import {
  HonkboxAuthError,
  HonkboxCapabilityUnavailableError,
  type HonkboxDispatchOptions,
  HonkboxScopeError,
} from "./provider";

/** One closed parametric prop. Dimensions are millimetres. */
export type OpenScadProp =
  | {
    readonly kind: "box";
    readonly width_mm: number;
    readonly depth_mm: number;
    readonly height_mm: number;
  }
  | {
    readonly kind: "cylinder";
    readonly diameter_mm: number;
    readonly height_mm: number;
    readonly segments: number;
  };

/** Wire request for `POST /v1/jobs/openscad`. */
export interface OpenScadJobRequest {
  readonly manifest: 1;
  readonly prop: OpenScadProp;
  readonly engine: { readonly openscad_version: string };
  readonly output: { readonly max_bytes: number };
  readonly timeout_secs?: number;
}

/** Accepted 202 response from `POST /v1/jobs/openscad`. */
export interface OpenScadJobAccepted {
  readonly job_id: string;
  readonly status: "queued";
  readonly bundle?: string;
}

export interface OpenScadCompletionArtifact {
  readonly name: string;
  readonly kind: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly artifact_id: string;
}

/** Path-free completion manifest emitted by an OpenSCAD prop job. */
export interface OpenScadJobCompletion {
  readonly manifest: 1;
  readonly openscad_version: string;
  readonly recipe_version: string;
  readonly recipe_sha256: string;
  readonly job: { readonly prop: OpenScadProp };
  readonly artifacts: readonly OpenScadCompletionArtifact[];
  readonly warnings: readonly string[];
  readonly stats: {
    readonly triangles: number;
    readonly min_mm: readonly [number, number, number,];
    readonly max_mm: readonly [number, number, number,];
  };
}

/** Optional submit controls. */
export interface SubmitHonkboxOpenScadJobOptions {
  /** Replay key, 1..=128 Unicode characters when supplied. */
  readonly idempotencyKey?: string;
}

/** Producer rejected the typed submission, including an idempotency conflict. */
export class HonkboxOpenScadConflictError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "HonkboxOpenScadConflictError";
  }
}

/** Validated canonical request, or a fail-closed explanation. */
export type OpenScadRequestValidation =
  | { readonly ok: true; readonly request: OpenScadJobRequest }
  | { readonly ok: false; readonly error: string };

/** @param value - unknown JSON value
 * @returns an object view, or undefined
 */
function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** Accept only the wire DTO's own fields; unknown executable controls fail closed. */
function hasClosedFields(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value,);
  const allowed = new Set([...required, ...optional,],);
  return keys.every((key,) => allowed.has(key,)) &&
    required.every((key,) => Object.prototype.hasOwnProperty.call(value, key,));
}

/** @param value - unknown dimension
 * @param min - advertised inclusive minimum
 * @param max - advertised inclusive maximum
 * @param field - diagnostic field name
 * @returns an error, or undefined when valid
 */
function dimensionError(value: unknown, min: number, max: number, field: string,): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value,) || value < min || value > max) {
    return `${field} must be finite and in ${String(min,)}..=${String(max,)}`;
  }

  return undefined;
}

/** @param value - unknown positive integer
 * @param max - advertised inclusive maximum
 * @param field - diagnostic field name
 * @returns an error, or undefined when valid
 */
function positiveIntegerError(value: unknown, max: number, field: string,): string | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value,) || value < 1 || value > max) {
    return `${field} must be an integer in 1..=${String(max,)}`;
  }

  return undefined;
}

/** Validate the advertised limits themselves before trusting them. */
function limitsError(limits: HonkboxOpenScadLimits | undefined,): string | undefined {
  if (!limits) { return "honkbox did not advertise openscad_limits"; }
  if (!Number.isSafeInteger(limits.maxOutputBytes,) || limits.maxOutputBytes < 1) {
    return "honkbox openscad_limits.max_output_bytes is invalid";
  }

  if (!Number.isSafeInteger(limits.defaultTimeoutSecs,) || limits.defaultTimeoutSecs < 1) {
    return "honkbox openscad_limits.default_timeout_secs is invalid";
  }

  if (
    !Number.isSafeInteger(limits.maxTimeoutSecs,) || limits.maxTimeoutSecs < 1 ||
    limits.defaultTimeoutSecs > limits.maxTimeoutSecs
  ) {
    return "honkbox openscad_limits.max_timeout_secs is invalid";
  }

  if (
    typeof limits.maxDimensionMm !== "number" || !Number.isFinite(limits.maxDimensionMm,) ||
    limits.maxDimensionMm <= 0
  ) {
    return "honkbox openscad_limits.max_dimension_mm is invalid";
  }

  if (
    typeof limits.minDimensionMm !== "number" || !Number.isFinite(limits.minDimensionMm,) ||
    limits.minDimensionMm <= 0 || limits.minDimensionMm > limits.maxDimensionMm
  ) {
    return "honkbox openscad_limits.min_dimension_mm is invalid";
  }

  if (!Number.isSafeInteger(limits.maxSegments,) || limits.maxSegments < 3) {
    return "honkbox openscad_limits.max_segments is invalid";
  }

  if (
    !Number.isSafeInteger(limits.minSegments,) || limits.minSegments < 3 ||
    limits.minSegments > limits.maxSegments
  ) {
    return "honkbox openscad_limits.min_segments is invalid";
  }

  return undefined;
}

type PropValidation =
  | { readonly ok: true; readonly prop: OpenScadProp }
  | { readonly ok: false; readonly error: string };

/** Parse only the two supported prop tags and reconstruct the canonical DTO. */
function validateProp(value: unknown, limits: HonkboxOpenScadLimits,): PropValidation {
  const prop = asRecord(value,);
  if (!prop) { return { ok: false, error: "prop must be an object", }; }

  if (prop.kind === "box") {
    if (!hasClosedFields(prop, ["kind", "width_mm", "depth_mm", "height_mm",],)) {
      return { ok: false, error: "box prop contains missing or unknown fields", };
    }

    for (const field of ["width_mm", "depth_mm", "height_mm",] as const) {
      const error = dimensionError(prop[field], limits.minDimensionMm, limits.maxDimensionMm, field,);
      if (error) { return { ok: false, error, }; }
    }

    return {
      ok: true,
      prop: {
        kind: "box",
        width_mm: prop.width_mm as number,
        depth_mm: prop.depth_mm as number,
        height_mm: prop.height_mm as number,
      },
    };
  }

  if (prop.kind === "cylinder") {
    if (!hasClosedFields(prop, ["kind", "diameter_mm", "height_mm", "segments",],)) {
      return { ok: false, error: "cylinder prop contains missing or unknown fields", };
    }

    for (const field of ["diameter_mm", "height_mm",] as const) {
      const error = dimensionError(prop[field], limits.minDimensionMm, limits.maxDimensionMm, field,);
      if (error) { return { ok: false, error, }; }
    }

    if (
      typeof prop.segments !== "number" || !Number.isSafeInteger(prop.segments,) ||
      prop.segments < limits.minSegments || prop.segments > limits.maxSegments
    ) {
      return {
        ok: false,
        error: `segments must be an integer in ${String(limits.minSegments,)}..=${String(limits.maxSegments,)}`,
      };
    }

    return {
      ok: true,
      prop: {
        kind: "cylinder",
        diameter_mm: prop.diameter_mm as number,
        height_mm: prop.height_mm as number,
        segments: prop.segments as number,
      },
    };
  }

  return { ok: false, error: 'prop.kind must be "box" or "cylinder"', };
}

/**
 * Validate an untrusted request against a supported live probe. Requires jobs,
 * OpenSCAD, an available `openscad` tool with `parametric_mesh`, advertised
 * limits and an exact installed-version match before returning a canonical DTO.
 */
export function validateHonkboxOpenScadRequest(
  probe: HonkboxProbeResult | undefined,
  value: unknown,
): OpenScadRequestValidation {
  if (!probe?.ok || !probe.supported) {
    return { ok: false, error: "honkbox capabilities are unavailable or unsupported", };
  }

  if (!isHonkboxFeatureEnabled(probe, "jobs",)) {
    return { ok: false, error: 'honkbox capability "jobs" is not available', };
  }

  if (!isHonkboxFeatureEnabled(probe, "openscad",)) {
    return { ok: false, error: 'honkbox capability "openscad" is not available', };
  }

  if (!isHonkboxExternalToolAvailable(probe, "openscad", "parametric_mesh",)) {
    return { ok: false, error: "honkbox OpenSCAD parametric_mesh tool is not available", };
  }

  const limits = probe.capabilities.openscadLimits;
  const error = limitsError(limits,);
  if (error || !limits) { return { ok: false, error: error ?? "invalid OpenSCAD limits", }; }

  const tool = probe.capabilities.externalTools?.tools.find((entry,) =>
    entry.id === "openscad" && entry.available && entry.capabilities.includes("parametric_mesh",)
  );

  if (!tool?.version) {
    return { ok: false, error: "honkbox OpenSCAD tool did not advertise its exact version", };
  }

  const request = asRecord(value,);
  if (!request || !hasClosedFields(request, ["manifest", "prop", "engine", "output",], ["timeout_secs",],)) {
    return { ok: false, error: "OpenSCAD request contains missing or unknown fields", };
  }

  if (request.manifest !== 1) {
    return { ok: false, error: "manifest must be 1", };
  }

  const engine = asRecord(request.engine,);
  if (!engine || !hasClosedFields(engine, ["openscad_version",],)) {
    return { ok: false, error: "engine must contain only openscad_version", };
  }

  if (engine.openscad_version !== tool.version) {
    return { ok: false, error: `engine.openscad_version must exactly match ${tool.version}`, };
  }

  const output = asRecord(request.output,);
  if (!output || !hasClosedFields(output, ["max_bytes",],)) {
    return { ok: false, error: "output must contain only max_bytes", };
  }

  const outputError = positiveIntegerError(output.max_bytes, limits.maxOutputBytes, "output.max_bytes",);
  if (outputError) { return { ok: false, error: outputError, }; }

  let timeoutSecs: number | undefined;
  if (request.timeout_secs !== undefined) {
    const timeoutError = positiveIntegerError(
      request.timeout_secs,
      limits.maxTimeoutSecs,
      "timeout_secs",
    );

    if (timeoutError) { return { ok: false, error: timeoutError, }; }
    timeoutSecs = request.timeout_secs as number;
  }

  const parsedProp = validateProp(request.prop, limits,);
  if (!parsedProp.ok) { return parsedProp; }

  return {
    ok: true,
    request: {
      manifest: 1,
      prop: parsedProp.prop,
      engine: { openscad_version: tool.version, },
      output: { max_bytes: output.max_bytes as number, },
      ...(timeoutSecs === undefined ? {} : { timeout_secs: timeoutSecs, }),
    },
  };
}

/** @param error - safeFetch failure
 * @returns the server's nested refusal message, when present
 */
function refusalReason(error: unknown,): string | undefined {
  const body = asRecord(asRecord(error,)?.body,);
  const message = asRecord(body?.error,)?.message;
  return typeof message === "string" && message.length > 0 ? message : undefined;
}

/** Map safeFetch's failure to the existing honkbox errors.
 * @throws {HonkboxAuthError|HonkboxScopeError|HonkboxOpenScadConflictError|HonkboxCapabilityUnavailableError}
 */
function throwSubmitError(
  result: { readonly error: unknown; readonly status?: number },
): never {
  const reason = refusalReason(result.error,) ??
    (result.error instanceof Error ? result.error.message : String(result.error,));

  if (result.status === 401) {
    throw new HonkboxAuthError(
      `honkbox bearer rejected (401 ${reason}) — check the apiKey, which is never logged`,
    );
  }

  if (result.status === 403) {
    throw new HonkboxScopeError(
      `honkbox missing scope (403 ${reason}) — check the scoped key grants; the key is never logged`,
    );
  }

  if (result.status === 409) {
    throw new HonkboxOpenScadConflictError(`honkbox OpenSCAD submit conflict (409 ${reason})`,);
  }

  throw new HonkboxCapabilityUnavailableError(
    `honkbox OpenSCAD submit failed${result.status ? ` (HTTP ${String(result.status,)})` : ""}: ${reason}`,
  );
}

/** Parse the closed 202 acceptance body. */
function parseAccepted(value: unknown,): OpenScadJobAccepted | undefined {
  const accepted = asRecord(value,);
  if (!accepted || !hasClosedFields(accepted, ["job_id", "status",], ["bundle",],)) {
    return undefined;
  }

  if (typeof accepted.job_id !== "string" || accepted.job_id.length === 0 || accepted.status !== "queued") {
    return undefined;
  }

  if (accepted.bundle !== undefined && (typeof accepted.bundle !== "string" || accepted.bundle.length === 0)) {
    return undefined;
  }

  return {
    job_id: accepted.job_id,
    status: "queued",
    ...(accepted.bundle === undefined ? {} : { bundle: accepted.bundle, }),
  };
}

/** Submit one validated typed OpenSCAD job. No raw SCAD, path or argv is accepted. */
export async function submitHonkboxOpenScadJob(
  opts: HonkboxDispatchOptions,
  request: OpenScadJobRequest,
  options: SubmitHonkboxOpenScadJobOptions = {},
): Promise<OpenScadJobAccepted> {
  const validated = validateHonkboxOpenScadRequest(opts.probe, request,);
  if (!validated.ok) {
    throw new HonkboxCapabilityUnavailableError(`invalid honkbox OpenSCAD request: ${validated.error}`,);
  }

  const idempotencyKey = options.idempotencyKey;
  if (
    idempotencyKey !== undefined &&
    (typeof idempotencyKey !== "string" || [...idempotencyKey,].length < 1 ||
      [...idempotencyKey,].length > 128 || /[\r\n]/.test(idempotencyKey,))
  ) {
    throw new HonkboxCapabilityUnavailableError("Idempotency-Key must be 1..=128 characters",);
  }

  const base = normalizeHonkboxBaseUrl(opts.config.baseUrl,);
  if (!base) {
    throw new HonkboxCapabilityUnavailableError("honkbox baseUrl must not be blank",);
  }

  const result = await safeFetch<unknown>(`${base}/jobs/openscad`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(opts.config.apiKey ? { Authorization: `Bearer ${opts.config.apiKey}`, } : {}),
      ...(idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey, }),
    },
    body: jsonStringifyOr(validated.request,),
    timeout: opts.config.timeout,
    handle401: false,
    includeErrorBody: true,
  },);

  if (!result.ok) {
    throwSubmitError(result,);
  }

  if (result.status !== 202) {
    throw new HonkboxCapabilityUnavailableError(
      `honkbox OpenSCAD submit answered HTTP ${String(result.status,)}, expected 202`,
    );
  }

  const accepted = parseAccepted(result.data,);
  if (!accepted) {
    throw new HonkboxCapabilityUnavailableError("honkbox OpenSCAD submit returned a malformed 202 response",);
  }

  return accepted;
}
