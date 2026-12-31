// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * HuggingFace source coordinates for model acquisition: repo/file name guards,
 * resolve URLs, and the read-only tree listing a download plan is built from.
 *
 * Every network read goes through {@link safeFetch} with `redirect: "manual"`,
 * so a redirect can never silently move the request to another host, and the
 * credential (when present) is only ever placed in an `Authorization` header —
 * never in a URL, an error message or a log line.
 */

import { proxyForUrl, safeFetch, } from "../../utils/safe-fetch";
import { cloneRecord, } from "./clone-record";

/** Hosts a HuggingFace leg may touch: the API host plus its CDN redirects. */
const HF_ALLOWED_HOSTS = ["huggingface.co", "hf.co",] as const;

/** Canonical API origin; the only place listing reads start. */
export const HF_API_ORIGIN = "https://huggingface.co";

/** @param endpoint - configured HF endpoint origin @returns normalized origin with no trailing slash */
export function normalizeHfApiOrigin(endpoint: string | undefined,): string {
  if (!endpoint) { return HF_API_ORIGIN; }
  return endpoint.replace(/\/+$/, "",);
}

function isLoopbackHostname(hostname: string,): boolean {
  const value = hostname.toLowerCase();
  return value === "localhost" || value === "127.0.0.1" || value === "::1" || value === "[::1]";
}

/** @param host - hostname @param endpoint - configured endpoint origin @returns whether the host is allowed for HF fetches */
export function isAllowedHfHostForEndpoint(host: string, endpoint: string | undefined,): boolean {
  if (endpoint) {
    try {
      const endpointUrl = new URL(endpoint,);
      if (!isLoopbackHostname(endpointUrl.hostname,)) { return false; }
      return host.toLowerCase() === endpointUrl.hostname.toLowerCase();
    } catch {
      return false;
    }
  }

  return isAllowedHfHost(host,);
}

/** Listing deadline and cap; a repo tree is JSON, not weights. */
const LIST_TIMEOUT_MS = 30_000;
const LIST_MAX_BYTES = 64 * 1024 * 1024;
const MAX_LIST_PAGES = 50;
const MAX_REPO_PATH_LENGTH = 1024;
const MAX_REVISION_LENGTH = 128;

/** One file entry from the repo tree. */
export interface HfFileEntry {
  /** Repo-relative POSIX path. */
  path: string;
  /** Byte size when the tree reports it. */
  sizeBytes?: number;
  /** SHA-256 of the fetched bytes (LFS entries only; git blobs are SHA-1). */
  sha256?: string;
}

/** File-listing outcome; failures are values, never throws. */
export type HfListResult =
  | { ok: true; files: HfFileEntry[] }
  | { ok: false; error: string; status?: number };

/** Options for {@link listHfRepoFiles}. */
export interface HfListOptions {
  /** `owner/name` repo id. */
  repo: string;
  /** Branch, tag or commit; defaults to `main`. */
  revision?: string;
  /** HF credential from the environment; never echoed. */
  token?: string;
  /** Configured HF API origin (loopback proxy); defaults to huggingface.co. */
  endpoint?: string;
  /** Transport seam for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Cancellation for the listing reads. */
  signal?: AbortSignal;
}

/**
 * @param host - hostname from a parsed URL
 * @returns whether the host is HuggingFace or one of its CDN subdomains
 */
export function isAllowedHfHost(host: string,): boolean {
  const value = host.toLowerCase();
  return HF_ALLOWED_HOSTS.some((allowed,) => value === allowed || value.endsWith(`.${allowed}`,));
}

/**
 * @param repo - raw `owner/name`
 * @returns the repo unchanged
 * @throws {Error} When the id is not exactly two safe segments
 */
export function assertHfRepo(repo: string,): string {
  const parts = repo.split("/",);
  if (parts.length !== 2 || !parts.every((part,) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part,))) {
    throw new Error("repo must be owner/name with [A-Za-z0-9._-] characters",);
  }

  return repo;
}

/**
 * @param path - repo-relative file path from a plan or the tree listing
 * @returns the normalized POSIX path
 * @throws {Error} When the path is absolute, too long, or carries a traversal segment
 */
export function assertHfRepoPath(path: string,): string {
  if (path.length === 0 || path.length > MAX_REPO_PATH_LENGTH) {
    throw new Error(`repo path must be 1-${MAX_REPO_PATH_LENGTH} characters`,);
  }

  if (path.startsWith("/",) || /\\|\0/.test(path,)) {
    throw new Error("repo path must be relative POSIX without backslashes",);
  }

  const segments = path.split("/",);
  const safe = segments.every((segment,) =>
    segment.length > 0 && segment !== "." && segment !== ".." && !/[/\\\0]/.test(segment,)
  );

  if (!safe) { throw new Error("repo path carries an empty, `.` or `..` segment",); }
  return segments.join("/",);
}

/**
 * @param revision - raw branch/tag/commit (undefined means the fallback)
 * @param fallback - default revision when the input is blank (defaults to `main`)
 * @returns the validated revision
 * @throws {Error} When the revision carries unsafe characters or segments
 */
export function normalizeHfRevision(revision: string | undefined, fallback = "main",): string {
  const value = revision?.trim() || fallback;
  if (
    value.length > MAX_REVISION_LENGTH || !/^[A-Za-z0-9._/-]+$/.test(value,) ||
    value.split("/",).some((segment,) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new Error("invalid revision",);
  }

  return value;
}

/**
 * @param token - HF credential, when configured
 * @returns the Authorization header object (empty without a token)
 */
export function hfAuthHeader(token: string | undefined,): Record<string, string> {
  return token ? { authorization: `Bearer ${token}`, } : {};
}

/**
 * @param repo - `owner/name`
 * @param revision - validated revision
 * @param path - validated repo-relative path
 * @param origin - API origin (default HuggingFace); loopback proxy must be validated by caller
 * @returns the canonical resolve URL for one file
 */
export function hfResolveUrl(repo: string, revision: string, path: string, origin = HF_API_ORIGIN,): string {
  const encodedPath = path.split("/",).map((segment,) => encodeURIComponent(segment,)).join("/",);
  const encodedRevision = revision.split("/",).map((segment,) => encodeURIComponent(segment,)).join("/",);
  return `${normalizeHfApiOrigin(origin,)}/${repo}/resolve/${encodedRevision}/${encodedPath}`;
}

/** @param data - one parsed tree page @returns the page's file entries */
function parseTreePage(data: unknown,): { ok: true; files: HfFileEntry[] } | { ok: false; error: string } {
  if (!Array.isArray(data,)) { return { ok: false, error: "malformed tree response", }; }
  const files: HfFileEntry[] = [];
  for (const entry of data) {
    const row = cloneRecord(entry,);
    if (!row) { return { ok: false, error: "malformed tree entry", }; }
    if (row["type"] !== "file") { continue; }
    const path = row["path"];
    if (typeof path !== "string") { return { ok: false, error: "tree entry without a path", }; }
    try {
      assertHfRepoPath(path,);
    } catch {
      return { ok: false, error: "tree entry carries an unsafe path", };
    }

    const size = typeof row["size"] === "number" ? row["size"] : undefined;
    const lfs = cloneRecord(row["lfs"],);
    let sha256: string | undefined;
    let sizeBytes = size;
    if (lfs) {
      const oid = lfs["oid"];
      if (typeof oid === "string" && /^[0-9a-f]{64}$/.test(oid,)) { sha256 = oid; }
      const lfsSize = lfs["size"];
      if (typeof lfsSize === "number") { sizeBytes = lfsSize; }
    }

    files.push({
      path,
      ...(sizeBytes !== undefined ? { sizeBytes, } : {}),
      ...(sha256 !== undefined ? { sha256, } : {}),
    },);
  }

  return { ok: true, files, };
}

/** @param header - the `Link` response header @param endpoint - configured HF endpoint origin @returns the next page URL when same-host */
function nextPageLink(header: string | null, endpoint?: string,): string | undefined {
  if (!header) { return undefined; }
  for (const part of header.split(",",)) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="?next"?/,);
    const candidate = match?.[1];
    if (!candidate) { continue; }
    const url = new URL(candidate,);
    const origin = endpoint ? normalizeHfApiOrigin(endpoint,) : undefined;
    const protocolOk = origin
      ? url.origin === origin && (url.protocol === "http:" || url.protocol === "https:")
      : url.protocol === "https:";

    const allowed = isAllowedHfHostForEndpoint(url.hostname, endpoint,);
    if (!protocolOk || !allowed) { return undefined; }
    return url.toString();
  }

  return undefined;
}

/**
 * List every file in a HuggingFace repo tree (paginated API read).
 * @param opts - repo coordinates, optional token and transport seam
 * @returns the file entries, or a failure value
 */
export async function listHfRepoFiles(opts: HfListOptions,): Promise<HfListResult> {
  try {
    assertHfRepo(opts.repo,);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "invalid repo", };
  }

  let revision: string;
  try {
    revision = normalizeHfRevision(opts.revision,);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "invalid revision", };
  }

  const encodedRevision = revision.split("/",).map((segment,) => encodeURIComponent(segment,)).join("/",);
  const origin = normalizeHfApiOrigin(opts.endpoint,);
  let url = `${origin}/api/models/${opts.repo}/tree/${encodedRevision}?recursive=true`;
  const files: HfFileEntry[] = [];

  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const result = await safeFetch<unknown>(url, {
      method: "GET",
      headers: hfAuthHeader(opts.token,),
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
          ? `HuggingFace listing failed [${result.status}]`
          : "HuggingFace listing failed",
        ...(result.status !== undefined ? { status: result.status, } : {}),
      };
    }

    const parsed = parseTreePage(result.data,);
    if (!parsed.ok) { return parsed; }
    files.push(...parsed.files,);

    const next = nextPageLink(result.headers.get("link",), opts.endpoint,);
    if (!next) { return { ok: true, files, }; }
    url = next;
  }

  return { ok: false, error: "HuggingFace listing exceeded the page cap", };
}
