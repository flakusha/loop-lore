// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ponytail: ModelScope's repo-files API truncates at 3000 entries with no
// cursor; add pagination only if a repo that large becomes a real target.

/**
 * ModelScope source coordinates for model acquisition: repo listing, download
 * URLs and host allowlist, all via the public modelscope.cn API.
 */

import { proxyForUrl, safeFetch, } from "../../utils/safe-fetch";
import { cloneRecord, } from "./clone-record";
import { assertHfRepo, assertHfRepoPath, normalizeHfRevision, } from "./hf-source";

/** Canonical API origin; the only place listing and download URLs start. */
export const MODELSCOPE_API_ORIGIN = "https://modelscope.cn";

/** Environment variable carrying the ModelScope access token. */
export const MODELSCOPE_TOKEN_ENV = "MODELSCOPE_TOKEN";

/** Hosts a ModelScope leg may touch: the API host plus its CDN redirects. */
const MODELSCOPE_ALLOWED_HOSTS = ["modelscope.cn", "modelscope.com",] as const;
const MODELSCOPE_DEFAULT_REVISION = "master";

/** Listing deadline and cap; a repo tree is JSON, not weights. */
const LIST_TIMEOUT_MS = 30_000;
const LIST_MAX_BYTES = 64 * 1024 * 1024;

interface ModelScopeFileEntry {
  path: string;
  sizeBytes?: number;
  sha256?: string;
}

interface ModelScopeListOptions {
  repo: string;
  revision?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

type ModelScopeListResult =
  | { ok: true; files: ModelScopeFileEntry[]; revision: string }
  | { ok: false; error: string; status?: number };

interface ModelScopeSource {
  readonly id: "modelscope";
  readonly defaultRevision: string;
  readonly tokenEnv: string;
  readonly hostLabel: string;
  assertRepo(repo: string,): string;
  normalizeRevision(revision: string | undefined,): string;
  resolveUrl(repo: string, revision: string, path: string,): string;
  isAllowedHost(host: string,): boolean;
  isAuthHost(host: string,): boolean;
  list(opts: ModelScopeListOptions,): Promise<ModelScopeListResult>;
}

function parseFilesResponse(
  data: unknown,
): { ok: true; files: ModelScopeFileEntry[] } | { ok: false; error: string } {
  const root = cloneRecord(data,);
  if (!root) { return { ok: false, error: "malformed ModelScope listing response", }; }
  const code = root["Code"];
  if (code !== 200 && code !== "200") { return { ok: false, error: "malformed ModelScope listing response", }; }
  const payload = cloneRecord(root["Data"],);
  const rows = payload?.["Files"];
  if (!Array.isArray(rows,)) { return { ok: false, error: "malformed ModelScope listing response", }; }

  const files: ModelScopeFileEntry[] = [];
  for (const entry of rows) {
    const row = cloneRecord(entry,);
    if (!row) { return { ok: false, error: "malformed ModelScope listing response", }; }
    if (row["Type"] !== "blob") { continue; }
    const path = row["Path"];
    if (typeof path !== "string") { return { ok: false, error: "malformed ModelScope listing response", }; }
    try {
      assertHfRepoPath(path,);
    } catch {
      return { ok: false, error: "ModelScope listing entry carries an unsafe path", };
    }

    const sizeBytes = typeof row["Size"] === "number" ? row["Size"] : undefined;
    const sha256Value = row["Sha256"];
    const sha256 = typeof sha256Value === "string" && /^[0-9a-f]{64}$/.test(sha256Value,)
      ? sha256Value
      : undefined;

    files.push({
      path,
      ...(sizeBytes !== undefined ? { sizeBytes, } : {}),
      ...(sha256 !== undefined ? { sha256, } : {}),
    },);
  }

  return { ok: true, files, };
}

async function listModelScopeFiles(opts: ModelScopeListOptions,): Promise<ModelScopeListResult> {
  let repo: string;
  let revision: string;
  try {
    repo = assertHfRepo(opts.repo,);
    revision = normalizeHfRevision(opts.revision, MODELSCOPE_DEFAULT_REVISION,);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "invalid source coordinates", };
  }

  const url = `${MODELSCOPE_API_ORIGIN}/api/v1/models/${repo}/repo/files?Revision=${
    encodeURIComponent(revision,)
  }&Recursive=true`;

  const result = await safeFetch<unknown>(url, {
    method: "GET",
    headers: opts.token ? { Authorization: `Bearer ${opts.token}`, } : {},
    maxSize: LIST_MAX_BYTES,
    timeout: LIST_TIMEOUT_MS,
    redirect: "manual",
    proxy: proxyForUrl(url,),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
    ...(opts.signal ? { signal: opts.signal, } : {}),
  },);

  if (!result.ok) {
    return {
      ok: false,
      error: result.status !== undefined
        ? `ModelScope listing failed [${result.status}]`
        : "ModelScope listing failed",
      ...(result.status !== undefined ? { status: result.status, } : {}),
    };
  }

  const parsed = parseFilesResponse(result.data,);
  if (!parsed.ok) { return parsed; }
  return { ok: true, files: parsed.files, revision, };
}

export const modelScopeSource: ModelScopeSource = {
  id: "modelscope",
  defaultRevision: MODELSCOPE_DEFAULT_REVISION,
  tokenEnv: MODELSCOPE_TOKEN_ENV,
  hostLabel: "ModelScope",
  assertRepo: assertHfRepo,
  normalizeRevision(revision,) {
    return normalizeHfRevision(revision, MODELSCOPE_DEFAULT_REVISION,);
  },
  resolveUrl(repo, revision, path,) {
    return `${MODELSCOPE_API_ORIGIN}/api/v1/models/${repo}/repo?Revision=${encodeURIComponent(revision,)}&FilePath=${
      encodeURIComponent(path,)
    }`;
  },
  isAllowedHost(host,) {
    const value = host.toLowerCase();
    return MODELSCOPE_ALLOWED_HOSTS.some((allowed,) => value === allowed || value.endsWith(`.${allowed}`,));
  },
  isAuthHost(host,) {
    return host.toLowerCase() === "modelscope.cn";
  },
  list: listModelScopeFiles,
};
