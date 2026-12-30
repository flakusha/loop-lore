// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Model source registry: one structural contract over the supported weight hosts
 * (HuggingFace, ModelScope, Hugging Bay, OpenFace), with a small adapter per host.
 */

import {
  assertHfRepo,
  hfResolveUrl,
  isAllowedHfHost,
  listHfRepoFiles,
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
  assertRepo(repo: string,): string;
  normalizeRevision(revision: string | undefined,): string;
  resolveUrl(repo: string, revision: string, path: string,): string;
  isAllowedHost(host: string,): boolean;
  isAuthHost(host: string,): boolean;
  list(opts: SourceListOptions,): Promise<SourceListResult>;
  openFile?(opts: SourceOpenOptions,): Promise<SourceOpenResult>;
}

const huggingFaceSource: ModelSource = {
  id: "huggingface",
  defaultRevision: "main",
  tokenEnv: "HF_TOKEN",
  hostLabel: "HuggingFace",
  assertRepo: assertHfRepo,
  normalizeRevision(revision,) {
    return normalizeHfRevision(revision,);
  },
  resolveUrl: hfResolveUrl,
  isAllowedHost: isAllowedHfHost,
  isAuthHost(host,) {
    return host.toLowerCase() === "huggingface.co";
  },
  async list(opts,) {
    let revision: string;
    try {
      assertHfRepo(opts.repo,);
      revision = normalizeHfRevision(opts.revision,);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "invalid source coordinates", };
    }

    const result = await listHfRepoFiles({
      repo: opts.repo,
      revision,
      ...(opts.token !== undefined ? { token: opts.token, } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
      ...(opts.signal ? { signal: opts.signal, } : {}),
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
