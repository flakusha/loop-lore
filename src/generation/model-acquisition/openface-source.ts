// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ponytail: one manifest read per plan; add caching only if repeated OpenFace
// lookups become a real hot path.

/**
 * OpenFace source adapter (manifest-only): reads a repo manifest and returns
 * file paths, sizes, SHA-256 hashes and the BitTorrent v2 infohash for external
 * handoff. Loop-lore has no BitTorrent client and never streams OpenFace bytes,
 * so the service rejects starting a direct download from this source.
 */

import { proxyForUrl, safeFetch, } from "../../utils/safe-fetch";
import { cloneRecord, } from "./clone-record";
import { assertHfRepoPath, normalizeHfRevision, } from "./hf-source";
import type { ModelSource, SourceFileEntry, SourceListOptions, SourceListResult, } from "./source";

/** Canonical OpenFace API origin (host from PLAN-model-sources-2026-12-30.md). */
export const OPENFACE_API_ORIGIN = "https://openface.co";

/** Hosts an OpenFace leg may touch: the API host and its subdomains. */
const OPENFACE_ALLOWED_HOSTS = ["openface.co",] as const;
const OPENFACE_DEFAULT_REVISION = "main";

/** Listing deadline and cap; a manifest is JSON, not weights. */
const LIST_TIMEOUT_MS = 30_000;
const LIST_MAX_BYTES = 64 * 1024 * 1024;
const MAX_REPO_SEGMENT_LENGTH = 64;
const REPO_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** Manifest-only handoff note emitted in plans and start rejections. */
export const OPENFACE_MANIFEST_ONLY_NOTE = "OpenFace is manifest-only: loop-lore does not stream OpenFace bytes";

/** Actionable handoff instruction for OpenFace bytes. */
export const OPENFACE_HANDOFF_NOTE =
  "Fetch the listed files with the openface CLI or a BitTorrent client using the infohash (or run openface serve as an HF_ENDPOINT proxy) and place them in the destination folder";

/**
 * @param repo - raw `{type}/{org}/{repo}` id
 * @returns the repo unchanged
 * @throws {Error} When the id is not exactly three safe segments
 */
export function assertOpenFaceRepo(repo: string,): string {
  const parts = repo.split("/",);
  if (
    parts.length !== 3 ||
    !parts.every((part,) => part.length <= MAX_REPO_SEGMENT_LENGTH && REPO_SEGMENT_RE.test(part,))
  ) {
    throw new Error("repo must be type/org/name with [A-Za-z0-9._-] characters",);
  }

  return repo;
}

/**
 * @param repo - `{type}/{org}/{repo}` id
 * @returns the manifest API URL
 */
export function openFaceManifestUrl(repo: string,): string {
  const encoded = repo.split("/",).map((segment,) => encodeURIComponent(segment,)).join("/",);
  return `${OPENFACE_API_ORIGIN}/api/v1/repos/${encoded}`;
}

/**
 * @param value - unknown JSON value
 * @returns a finite non-negative size, or undefined
 */
function asSize(value: unknown,): number | undefined {
  return typeof value === "number" && Number.isFinite(value,) && value >= 0 ? value : undefined;
}

/**
 * @param value - unknown JSON value
 * @returns normalized lowercase SHA-256, or undefined
 */
function asSha256(value: unknown,): string | undefined {
  return typeof value === "string" && /^[0-9a-fA-F]{64}$/u.test(value,) ? value.toLowerCase() : undefined;
}

/**
 * @param value - unknown JSON value
 * @returns a bounded non-empty infohash, or undefined
 */
function asInfohash(value: unknown,): string | undefined {
  if (typeof value !== "string") { return undefined; }
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : undefined;
}

/**
 * @param data - parsed manifest JSON
 * @returns mapped file entries or a malformed-response failure
 */
function parseManifest(
  data: unknown,
): { ok: true; files: SourceFileEntry[] } | { ok: false; error: string } {
  const malformed = { ok: false as const, error: "malformed OpenFace manifest response", };
  const root = cloneRecord(data,);
  if (!root) { return malformed; }
  const manifest = cloneRecord(root["manifest"],);
  const rows = Array.isArray(root["files"],)
    ? root["files"]
    : Array.isArray(manifest?.["files"],)
    ? manifest["files"]
    : undefined;

  if (!rows) { return malformed; }

  const rootInfohash = asInfohash(root["infohash_v2"],) ?? asInfohash(root["infohashV2"],) ??
    asInfohash(manifest?.["infohash_v2"],) ?? asInfohash(manifest?.["infohashV2"],) ??
    asInfohash(root["infohash"],) ?? asInfohash(manifest?.["infohash"],);

  const files: SourceFileEntry[] = [];
  for (const entry of rows) {
    const row = cloneRecord(entry,);
    if (!row) { return malformed; }
    const path = row["path"];
    if (typeof path !== "string") { return malformed; }
    try {
      assertHfRepoPath(path,);
    } catch {
      return { ok: false, error: "OpenFace manifest entry carries an unsafe path", };
    }

    const sizeBytes = asSize(row["sizeBytes"],) ?? asSize(row["size_bytes"],) ?? asSize(row["size"],);
    const sha256 = asSha256(row["sha256"],) ?? asSha256(row["Sha256"],);
    const infohash = asInfohash(row["infohash_v2"],) ?? asInfohash(row["infohashV2"],) ??
      asInfohash(row["infohash"],) ?? rootInfohash;

    files.push({
      path,
      ...(sizeBytes !== undefined ? { sizeBytes, } : {}),
      ...(sha256 !== undefined ? { sha256, } : {}),
      ...(infohash !== undefined ? { infohash, } : {}),
    },);
  }

  return { ok: true, files, };
}

async function listOpenFaceFiles(opts: SourceListOptions,): Promise<SourceListResult> {
  let repo: string;
  let revision: string;
  try {
    repo = assertOpenFaceRepo(opts.repo,);
    revision = normalizeHfRevision(opts.revision, OPENFACE_DEFAULT_REVISION,);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "invalid source coordinates", };
  }

  const url = openFaceManifestUrl(repo,);
  const result = await safeFetch<unknown>(url, {
    method: "GET",
    headers: {},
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
        ? `OpenFace manifest request failed [${result.status}]`
        : "OpenFace manifest request failed",
      ...(result.status !== undefined ? { status: result.status, } : {}),
    };
  }

  const parsed = parseManifest(result.data,);
  if (!parsed.ok) { return parsed; }
  return { ok: true, files: parsed.files, revision, };
}

export const openFaceSource: ModelSource = {
  id: "openface",
  defaultRevision: OPENFACE_DEFAULT_REVISION,
  tokenEnv: null,
  hostLabel: "OpenFace",
  assertRepo: assertOpenFaceRepo,
  normalizeRevision(revision,) {
    return normalizeHfRevision(revision, OPENFACE_DEFAULT_REVISION,);
  },
  resolveUrl(repo,) {
    return openFaceManifestUrl(repo,);
  },
  isAllowedHost(host,) {
    const value = host.toLowerCase();
    return OPENFACE_ALLOWED_HOSTS.some((allowed,) => value === allowed || value.endsWith(`.${allowed}`,));
  },
  isAuthHost(host,) {
    return host.toLowerCase() === "openface.co";
  },
  list: listOpenFaceFiles,
};
