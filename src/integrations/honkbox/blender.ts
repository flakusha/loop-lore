// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400
/** Closed typed clients for honkbox's Blender asset-job and mesh-reroute routes.
 * These target honkbox only; the local Blender bridge is a separate boundary.
 */

import { type FetchResult, jsonStringifyOr, safeFetch, } from "../../utils";
import {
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

/** Paths relative to the `/v1`-inclusive provider base URL. */
export const HONKBOX_BLENDER_JOB_PATH = "/jobs/blender";
export const HONKBOX_MESH_REROUTE_PATH = "/mesh/reroute";

/** Registry id and capability honkbox advertises for headless Blender work. */
export const HONKBOX_BLENDER_TOOL_ID = "blender";
export const HONKBOX_BLENDER_TOOL_CAPABILITY = "render";

/** Raised when the capability or route is absent. Never falls back to the
 * local Blender bridge — a missing honkbox boundary is a hard failure. */
export class HonkboxBlenderUnavailableError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "HonkboxBlenderUnavailableError";
  }
}

/** Mesh formats honkbox's Blender route reads from the artifact store. */
export type BlenderMeshFormat = "glb" | "obj" | "ply";

/** Tagged stage records — the only wire shape honkbox's route admits. */
export type BlenderStage =
  | { readonly op: "uv_unpack"; readonly margin: number }
  | { readonly op: "uv_pack" }
  | { readonly op: "voxel_remesh"; readonly voxel_size: number }
  | { readonly op: "quadriflow"; readonly target_faces: number }
  | { readonly op: "attach_texture"; readonly image_id: string; readonly node: string }
  | { readonly op: "bake"; readonly maps: readonly string[]; readonly resolution: number }
  | { readonly op: "export_glb" }
  | { readonly op: "turntable"; readonly frames: number; readonly resolution: number }
  | { readonly op: "thumbnail"; readonly frames: number; readonly resolution: number };

/** Wire request for `POST /v1/jobs/blender`. The mesh is always an artifact id. */
export interface BlenderJobRequest {
  readonly manifest: 1;
  readonly input: {
    readonly asset_id: string;
    readonly format: BlenderMeshFormat;
    readonly sha256: string;
  };
  readonly stages: readonly BlenderStage[];
  readonly params?: {
    readonly seed?: number;
    readonly prefix?: string;
    readonly timeout_secs?: number;
  };
  readonly engine: {
    readonly blender_version: string;
    readonly script_version?: string;
  };
  readonly output: { readonly format: string; readonly max_bytes: number };
}

/** Accepted 202 body from `POST /v1/jobs/blender`. */
export interface BlenderJobAccepted {
  readonly job_id: string;
  readonly status: "queued";
  readonly bundle?: string;
}

/** One chat turn for `POST /v1/mesh/reroute` (hop-by-hop hints go in headers). */
export interface MeshRerouteRequest {
  readonly model: string;
  readonly messages: readonly { readonly role: string; readonly content: string }[];
}

/** Routing hints read by honkbox and never forwarded upstream. */
export interface MeshRerouteHints {
  readonly scope?: string;
  readonly target?: readonly string[];
  readonly exclude?: readonly string[];
}

/** Minimal parsed chat-turn response returned by the reroute. */
export interface MeshRerouteOutcome {
  readonly status: number;
  readonly content: string;
  readonly model?: string;
}

/** Optional submit controls shared by both routes. */
export interface SubmitHonkboxBlenderOptions {
  /** Replay key, 1..=128 characters when supplied. */
  readonly idempotencyKey?: string;
  /** Mesh routing hints (reroute only; ignored by the Blender job route). */
  readonly hints?: MeshRerouteHints;
}

const SHA256_RE = /^[0-9a-f]{64}$/;

/** @param value - unknown JSON value
 * @returns an object view, or undefined
 */
function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** @param error - safeFetch failure with an opt-in error body
 * @returns the server's nested message, when present
 */
function refusalReason(error: unknown,): string | undefined {
  const message = asRecord(asRecord(asRecord(error,)?.body,)?.error,)?.message;
  return typeof message === "string" && message.length > 0 ? message : undefined;
}

/** Map a failure to the existing honkbox errors; a missing route is named.
 * @throws {HonkboxAuthError|HonkboxScopeError|HonkboxBlenderUnavailableError|HonkboxCapabilityUnavailableError}
 */
function throwSubmitError(result: Extract<FetchResult<unknown>, { ok: false }>,): never {
  const reason = refusalReason(result.error,) ??
    (result.error instanceof Error ? result.error.message : String(result.error,));

  if (result.status === 401) {
    throw new HonkboxAuthError(`honkbox bearer rejected (401 ${reason})`,);
  }

  if (result.status === 403) {
    throw new HonkboxScopeError(
      `honkbox missing scope (403 ${reason}) — check the scoped key grants; the key is never logged`,
    );
  }

  if (result.status === 404) {
    throw new HonkboxBlenderUnavailableError(`honkbox route unavailable (404 ${reason})`,);
  }

  throw new HonkboxCapabilityUnavailableError(
    `honkbox request failed${result.status ? ` (HTTP ${String(result.status,)})` : ""}: ${reason}`,
  );
}

/** @param result - safeFetch outcome
 * @param expected - required success status
 * @returns the parsed response body
 * @throws {HonkboxAuthError|HonkboxScopeError|HonkboxBlenderUnavailableError|HonkboxCapabilityUnavailableError}
 */
function unwrap(result: FetchResult<unknown>, expected: number,): unknown {
  if (!result.ok) { throwSubmitError(result,); }
  if (result.status !== expected) {
    throw new HonkboxCapabilityUnavailableError(
      `honkbox answered HTTP ${String(result.status,)}, expected ${String(expected,)}`,
    );
  }

  return result.data;
}

/** Fail closed before I/O when the honkbox side cannot accept Blender work.
 * @throws {HonkboxBlenderUnavailableError}
 */
function assertBlenderAvailable(opts: HonkboxDispatchOptions,) {
  if (!isHonkboxExternalToolAvailable(opts.probe, HONKBOX_BLENDER_TOOL_ID, HONKBOX_BLENDER_TOOL_CAPABILITY,)) {
    throw new HonkboxBlenderUnavailableError(
      'honkbox external tool "blender" with capability "render" is not available',
    );
  }

  for (const key of ["jobs", "blender",] as const) {
    if (!isHonkboxFeatureEnabled(opts.probe, key,)) {
      throw new HonkboxBlenderUnavailableError(`honkbox capability "${key}" is not available`,);
    }
  }
}

/** Submit one typed Blender asset job. No paths, raw scripts or argv cross this boundary. */
export async function submitHonkboxBlenderJob(
  opts: HonkboxDispatchOptions,
  request: BlenderJobRequest,
  options: SubmitHonkboxBlenderOptions = {},
): Promise<BlenderJobAccepted> {
  assertBlenderAvailable(opts,);

  if (
    request.manifest !== 1 || !SHA256_RE.test(request.input?.asset_id ?? "",) ||
    !SHA256_RE.test(request.input?.sha256 ?? "",) || request.output?.format !== "glb" ||
    !Array.isArray(request.stages,) || request.stages.length === 0
  ) {
    throw new HonkboxBlenderUnavailableError("invalid honkbox Blender request",);
  }

  const base = normalizeHonkboxBaseUrl(opts.config.baseUrl,);
  if (!base) {
    throw new HonkboxBlenderUnavailableError("honkbox baseUrl must not be blank",);
  }

  const result = await safeFetch<unknown>(`${base}${HONKBOX_BLENDER_JOB_PATH}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(opts.config.apiKey ? { Authorization: `Bearer ${opts.config.apiKey}`, } : {}),
      ...(options.idempotencyKey === undefined ? {} : { "Idempotency-Key": options.idempotencyKey, }),
    },
    body: jsonStringifyOr(request,),
    timeout: opts.config.timeout,
    handle401: false,
    includeErrorBody: true,
  },);

  const data = asRecord(unwrap(result, 202,),);
  if (
    !data || typeof data.job_id !== "string" || data.job_id.length === 0 || data.status !== "queued" ||
    (data.bundle !== undefined && (typeof data.bundle !== "string" || data.bundle.length === 0))
  ) {
    throw new HonkboxCapabilityUnavailableError("malformed honkbox Blender 202 response",);
  }

  return {
    job_id: data.job_id,
    status: "queued",
    ...(data.bundle === undefined ? {} : { bundle: data.bundle as string, }),
  };
}

/** Forward one chat turn through honkbox's mesh reroute. Hints stay local. */
export async function submitHonkboxMeshReroute(
  opts: HonkboxDispatchOptions,
  request: MeshRerouteRequest,
  options: SubmitHonkboxBlenderOptions = {},
): Promise<MeshRerouteOutcome> {
  if (!isHonkboxFeatureEnabled(opts.probe, "mesh",)) {
    throw new HonkboxBlenderUnavailableError('honkbox capability "mesh" is not available',);
  }

  if (request.model.length === 0 || request.messages.length === 0) {
    throw new HonkboxBlenderUnavailableError("invalid honkbox mesh reroute request",);
  }

  const base = normalizeHonkboxBaseUrl(opts.config.baseUrl,);
  if (!base) {
    throw new HonkboxBlenderUnavailableError("honkbox baseUrl must not be blank",);
  }

  const hints = options.hints ?? {};
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(opts.config.apiKey ? { Authorization: `Bearer ${opts.config.apiKey}`, } : {}),
    ...(options.idempotencyKey === undefined ? {} : { "Idempotency-Key": options.idempotencyKey, }),
    ...(hints.scope ? { "x-mesh-scope": hints.scope, } : {}),
    ...(hints.target?.length ? { "x-mesh-target": hints.target.join(",",), } : {}),
    ...(hints.exclude?.length ? { "x-mesh-exclude": hints.exclude.join(",",), } : {}),
  };

  const result = await safeFetch<unknown>(`${base}${HONKBOX_MESH_REROUTE_PATH}`, {
    method: "POST",
    headers,
    body: jsonStringifyOr(request,),
    timeout: opts.config.timeout,
    handle401: false,
    includeErrorBody: true,
  },);

  const data = asRecord(unwrap(result, 200,),);
  const choice = asRecord(Array.isArray(data?.choices,) ? data.choices[0] : undefined,);
  const message = asRecord(choice?.message,);
  if (!message || typeof message.content !== "string") {
    throw new HonkboxCapabilityUnavailableError("malformed honkbox mesh reroute response",);
  }

  return {
    status: 200,
    content: message.content,
    ...(typeof data?.model === "string" ? { model: data.model, } : {}),
  };
}
