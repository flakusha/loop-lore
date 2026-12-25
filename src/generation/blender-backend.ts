// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Backend seam for POST /api/v1/generation/blender. The route resolves one
 * backend (honkbox or the local headless bridge), then drives the same
 * submit -> collect contract, so a honkbox-free environment is a selection
 * change rather than a second route.
 *
 * v1 decisions: the Blender version pin stays exact (4.5.15), there is no
 * automatic failover between backends, and a selected backend that cannot
 * serve the request fails named (the route answers 501).
 */
import type { Kysely, } from "kysely";
import type { AssetLinkInput, } from "../assets/service/types";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import type { BlenderJobRequest, } from "../integrations/honkbox/blender";
import { submitHonkboxBlenderJob, } from "../integrations/honkbox/blender";
import { cancelHonkboxJob, } from "../integrations/honkbox/provider";
import { honkboxCustomProviderConfig, } from "../integrations/honkbox/provider-config";
import type { PersistBlenderGlbResult, } from "./blender-glb-persistence";
import {
  collectHonkboxBlenderJob,
  type HonkboxBlenderTarget,
  honkboxBlenderTarget,
} from "./honkbox-blender-dispatch";

export type BlenderBackendId = "honkbox" | "local";

/** Operator selection value; "none" disables the Blender route. */
export type BlenderBackendSelection = BlenderBackendId | "none";

/** What a backend can do right now, for admin/status surfaces. */
export interface BlenderBackendCapabilities {
  readonly available: boolean;
  readonly reason?: string;
  readonly blenderVersion?: string;
  readonly stages?: readonly string[];
}

/**
 * Per-request context shared by submit and collect: asset staging, the
 * persisted model's owner/links, and the caller's replay key.
 */
export interface BlenderBackendJobOptions {
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly ownerId: string;
  readonly links: readonly AssetLinkInput[];
  /** Replay key for backends with a remote submit, 1..=128 characters. */
  readonly idempotencyKey?: string;
  /** Overall collection deadline for backends that stream progress. */
  readonly deadlineMs?: number;
}

/** Persisted GLB, or a named terminal job outcome; errors throw. */
export type BlenderBackendCollectResult =
  | PersistBlenderGlbResult
  | { ok: false; reason: "cancelled" | "failed"; detail: string };

/**
 * One Blender backend. submit starts a job, collect waits for it and persists
 * the model asset, cancel asks the backend to stop it when it can.
 */
export interface BlenderBackend {
  readonly id: BlenderBackendId;
  capabilities(): Promise<BlenderBackendCapabilities>;
  submit(request: BlenderJobRequest, options: BlenderBackendJobOptions,): Promise<{ jobId: string }>;
  collect(jobId: string, options: BlenderBackendJobOptions,): Promise<BlenderBackendCollectResult>;
  cancel(jobId: string,): Promise<boolean>;
}

/** No Blender backend can serve the request (route answers 501). */
export class BlenderBackendUnavailableError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "BlenderBackendUnavailableError";
  }
}

/** The caller asked for work the selected backend cannot express (route answers 400). */
export class BlenderBackendInvalidRequestError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "BlenderBackendInvalidRequestError";
  }
}

/** Honkbox adapter: submit posts one typed job, collect drains its event feed. */
class HonkboxBlenderBackend implements BlenderBackend {
  readonly id = "honkbox" as const;

  constructor(private readonly target: HonkboxBlenderTarget,) {}

  capabilities(): Promise<BlenderBackendCapabilities> {
    return Promise.resolve({ available: true, },);
  }

  async submit(
    request: BlenderJobRequest,
    options: BlenderBackendJobOptions,
  ): Promise<{ jobId: string }> {
    const config = honkboxCustomProviderConfig({ ...this.target.endpoint, model: "default", },);
    const accepted = await submitHonkboxBlenderJob(
      { config, probe: this.target.probe, },
      request,
      options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey, },
    );

    return { jobId: accepted.job_id, };
  }

  collect(jobId: string, options: BlenderBackendJobOptions,): Promise<BlenderBackendCollectResult> {
    return collectHonkboxBlenderJob({
      endpoint: this.target.endpoint,
      probe: this.target.probe,
      jobId,
      database: options.database,
      uploadDir: options.uploadDir,
      ownerId: options.ownerId,
      links: options.links,
      ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs, }),
    },);
  }

  cancel(jobId: string,): Promise<boolean> {
    const config = honkboxCustomProviderConfig({ ...this.target.endpoint, model: "default", },);
    return cancelHonkboxJob({ config, probe: this.target.probe, localAdmission: true, }, jobId,);
  }
}

/** Plugin-registered backend instances, keyed by id (core `blender-local` registers "local"). */
const backends = new Map<BlenderBackendId, BlenderBackend>();

/** Register or replace one backend instance. */
export function registerBlenderBackend(backend: BlenderBackend,): void {
  backends.set(backend.id, backend,);
}

/** Drop one backend instance (plugin unload). */
export function unregisterBlenderBackend(id: BlenderBackendId,): void {
  backends.delete(id,);
}

/** Test seam: forget every registered backend. */
export function __resetBlenderBackends(): void {
  backends.clear();
}

/** A selected backend, or the reason the route must refuse. */
export type BlenderBackendResolution =
  | { readonly ok: true; readonly backend: BlenderBackend }
  | { readonly ok: false; readonly reason: string };

/** Injectable dependencies for tests; production uses the real probes. */
export interface BlenderBackendResolveDeps {
  readonly honkboxTarget?: typeof honkboxBlenderTarget;
}

/**
 * Resolve the configured Blender backend. No automatic failover: a pinned
 * backend that is unavailable is named, never replaced by the other one.
 * @param opts - server config and database, plus optional test dependencies
 * @returns the ready backend or the refusal reason
 */
export async function resolveBlenderBackend(opts: {
  readonly config: Config;
  readonly database: Kysely<DB>;
  readonly deps?: BlenderBackendResolveDeps;
},): Promise<BlenderBackendResolution> {
  const selection = opts.config.integrations.blender.backend;

  if (selection === "none") {
    return { ok: false, reason: 'Blender generation is disabled (integrations.blender.backend is "none").', };
  }

  if (selection === "honkbox") {
    const target = await (opts.deps?.honkboxTarget ?? honkboxBlenderTarget)({
      config: opts.config,
      database: opts.database,
    },);

    if (!target) {
      return {
        ok: false,
        reason:
          'No honkbox Blender backend available: configure the honkbox provider or set integrations.blender.backend to "local".',
      };
    }

    return { ok: true, backend: new HonkboxBlenderBackend(target,), };
  }

  const backend = backends.get("local",);
  if (!backend) {
    return {
      ok: false,
      reason: "No local Blender backend available: the blender-local plugin is not loaded.",
    };
  }

  const capabilities = await backend.capabilities();
  if (!capabilities.available) {
    return {
      ok: false,
      reason: `No local Blender backend available: ${capabilities.reason ?? "Blender binary is unavailable"}`,
    };
  }

  return { ok: true, backend, };
}
