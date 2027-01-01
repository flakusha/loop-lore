// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Model source registry: one structural contract over the supported weight hosts
 * (HuggingFace, ModelScope, Hugging Bay, OpenFace), with a small adapter per host.
 */

import {
  assertHfRepo,
  HF_API_ORIGIN,
  hfResolveUrl,
  isAllowedHfHostForEndpoint,
  listHfRepoFiles,
  normalizeHfApiOrigin,
  normalizeHfRevision,
} from "./hf-source";
import { huggingBaySource, } from "./huggingbay-source";
import { modelScopeSource, } from "./modelscope-source";
import { openFaceSource, } from "./openface-source";

import type { ModelSourceId, } from "../../../packages/core/src/config/schema/generation";
export type { ModelSourceId, };
export const MODEL_SOURCE_IDS = ["huggingface", "modelscope", "huggingbay", "openface",] as const;

export interface SourceFileEntry {
  path: string;
  sizeBytes?: number;
  sha256?: string;
  /** BitTorrent v2 infohash when the source publishes one (OpenFace manifests). */
  infohash?: string;
}

export interface SourceListOptions {
  repo: string;
  revision?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export type SourceListResult =
  | { ok: true; files: SourceFileEntry[]; revision: string }
  | { ok: false; error: string; status?: number };

export interface SourceOpenOptions {
  repo: string;
  revision: string;
  path: string;
  token?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface SourceOpenResult {
  response: Response;
  onVerified?: () => Promise<void>;
}

export interface ModelSource {
  readonly id: ModelSourceId;
  readonly defaultRevision: string;
  readonly tokenEnv: string | null;
  readonly hostLabel: string;
  /** Configured API origin for this source instance (HF proxy endpoint). */
  readonly endpoint?: string;
  assertRepo(repo: string,): string;
  normalizeRevision(revision: string | undefined,): string;
  resolveUrl(repo: string, revision: string, path: string,): string;
  isAllowedHost(host: string,): boolean;
  isAuthHost(host: string,): boolean;
  list(opts: SourceListOptions,): Promise<SourceListResult>;
  openFile?(opts: SourceOpenOptions,): Promise<SourceOpenResult>;
}

/** @param opts - optional HF endpoint origin (validated loopback) @returns a HuggingFace model source */
export function createHuggingFaceSource(opts?: { endpoint?: string },): ModelSource {
  const endpoint = opts?.endpoint ? normalizeHfApiOrigin(opts.endpoint,) : undefined;
  return {
    id: "huggingface",
    defaultRevision: "main",
    tokenEnv: "HF_TOKEN",
    hostLabel: "HuggingFace",
    ...(endpoint ? { endpoint, } : {}),
    assertRepo: assertHfRepo,
    normalizeRevision(revision,) {
      return normalizeHfRevision(revision,);
    },
    resolveUrl(repo, revision, path,) {
      return hfResolveUrl(repo, revision, path, endpoint ?? HF_API_ORIGIN,);
    },
    isAllowedHost(host,) {
      return isAllowedHfHostForEndpoint(host, endpoint,);
    },
    isAuthHost(host,) {
      return host.toLowerCase() === "huggingface.co";
    },
    async list(listOpts,) {
      let revision: string;
      try {
        assertHfRepo(listOpts.repo,);
        revision = normalizeHfRevision(listOpts.revision,);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "invalid source coordinates", };
      }

      const result = await listHfRepoFiles({
        repo: listOpts.repo,
        revision,
        ...(endpoint ? { endpoint, } : {}),
        ...(listOpts.token !== undefined ? { token: listOpts.token, } : {}),
        ...(listOpts.fetchImpl ? { fetchImpl: listOpts.fetchImpl, } : {}),
        ...(listOpts.signal ? { signal: listOpts.signal, } : {}),
      },);

      if (!result.ok) {
        return {
          ok: false,
          error: result.error,
          ...(result.status !== undefined ? { status: result.status, } : {}),
        };
      }

      return { ok: true, files: result.files, revision, };
    },
  };
}

const huggingFaceSource: ModelSource = createHuggingFaceSource();

/**
 * @param value - raw source id
 * @returns whether the value names a supported model source
 */
export function isModelSourceId(value: string,): value is ModelSourceId {
  return (MODEL_SOURCE_IDS as readonly string[]).includes(value,);
}

/**
 * @param id - supported model source id
 * @returns the adapter for that source
 */
export function getModelSource(id: ModelSourceId,): ModelSource {
  if (id === "huggingface") { return huggingFaceSource; }
  if (id === "modelscope") { return modelScopeSource; }
  if (id === "huggingbay") { return huggingBaySource; }
  return openFaceSource;
}
