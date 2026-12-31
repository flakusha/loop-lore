// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 320
// Cohesive single-file streaming downloader: SSRF-safe redirects, caps,
// digest verification and atomic rename share one transfer contract.

/**
 * Direct weight download from a model source (HuggingFace, ModelScope or
 * Hugging Bay): streams one or more repo files into a destination directory,
 * enforcing size caps and an optional SHA-256, writing through a temp file so
 * a final path only ever holds complete bytes. OpenFace is manifest-only and
 * rejected before any filesystem or network side effect.
 *
 * Redirects are followed by hand and each hop must stay on a host the source
 * allows (the API host or its CDN), so a resolve URL can never steer the fetch
 * to an arbitrary origin. The credential is sent only to the source auth host
 * and never appears in an error or a progress event.
 */

import { createHash, randomUUID, } from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, } from "node:path";
import { type FetchResult, proxyForUrl, safeFetch, } from "../../utils/safe-fetch";
import { assertHfRepoPath, } from "./hf-source";
import { OPENFACE_HANDOFF_NOTE, OPENFACE_MANIFEST_ONLY_NOTE, } from "./openface-source";
import { createHuggingFaceSource, getModelSource, type ModelSource, type ModelSourceId, } from "./source";

/** Default per-file cap (32 GiB); callers may narrow it. */
export const DEFAULT_MAX_FILE_BYTES = 32 * 1024 * 1024 * 1024;

/** Default total cap for one download job (64 GiB). */
export const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024 * 1024;

/** Only the response headers are awaited under this deadline; the body is not. */
const HEADER_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;

/** One planned file (the `LocalModelFile` contract minus the URL). */
export interface DirectDownloadFile {
  /** Repo-relative POSIX path; also the destination file name. */
  path: string;
  /** Exact byte size when known; enforced after the body. */
  sizeBytes?: number;
  /** Expected SHA-256 hex when known; enforced before the rename. */
  sha256?: string;
}

/** Progress snapshot emitted while bytes stream in. */
export interface DirectDownloadProgress {
  /** File currently being written. */
  file: string;
  /** Bytes written for the current file. */
  fileBytes: number;
  /** Known size of the current file, when planned. */
  fileTotalBytes?: number;
  /** Files already finished (downloaded or skipped). */
  completedFiles: number;
  /** Total planned files. */
  totalFiles: number;
  /** Bytes written across the whole job so far. */
  totalBytes: number;
}

/** Options for {@link downloadSourceFiles}. */
export interface DirectDownloadOptions {
  /** Model source id; defaults to `huggingface`. */
  source?: ModelSourceId;
  /** `owner/name` repo id. */
  repo: string;
  /** Branch, tag or commit; defaults to the source default revision (`main`). */
  revision?: string;
  /** The planned files, in download order. */
  files: readonly DirectDownloadFile[];
  /** Absolute destination directory (already resolved under the models root). */
  destinationDir: string;
  /** Source credential from the environment; never echoed. */
  token?: string;
  /** Replace an existing destination file instead of failing on mismatch. */
  overwrite?: boolean;
  /** Cancellation; an aborted job removes its temp file and stops. */
  signal?: AbortSignal;
  /** Transport seam for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Per-file cap; defaults to {@link DEFAULT_MAX_FILE_BYTES}. */
  maxFileBytes?: number;
  /** Whole-job cap; defaults to {@link DEFAULT_MAX_TOTAL_BYTES}. */
  maxTotalBytes?: number;
  /** Optional HuggingFace endpoint origin (validated loopback proxy). */
  hfEndpoint?: string;
  /** Progress sink; called per streamed chunk. */
  onProgress?: (progress: DirectDownloadProgress,) => void;
}

/** One finished file. */
export interface DirectDownloadFileOutcome {
  path: string;
  state: "downloaded" | "skipped";
  bytes: number;
  sha256: string;
}

/** Whole-job outcome; a cancellation carries the files finished before it. */
export type DirectDownloadResult =
  | { ok: true; files: DirectDownloadFileOutcome[]; totalBytes: number }
  | { ok: false; error: string; cancelled: boolean; files: DirectDownloadFileOutcome[]; totalBytes: number };

/** Shared per-file context so the download loop stays one call. */
interface DownloadContext {
  source: ModelSource;
  repo: string;
  revision: string;
  destinationDir: string;
  token?: string;
  overwrite: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  maxFileBytes: number;
  maxTotalBytes: number;
  totalFiles: number;
  onProgress?: (progress: DirectDownloadProgress,) => void;
}

/**
 * @param root - destination directory
 * @param candidate - resolved path to test
 * @returns whether the path is a strict descendant of the root
 */
function isInside(root: string, candidate: string,): boolean {
  const rel = relative(root, candidate,);
  return rel.length > 0 && !rel.startsWith("..",) && !isAbsolute(rel,);
}

/**
 * @param error - caught value
 * @param signal - the job's cancellation signal
 * @returns whether the failure was a cancellation
 */
function isAbort(error: unknown, signal?: AbortSignal,): boolean {
  if (signal?.aborted) { return true; }
  return error instanceof Error && (error.name === "AbortError" || /abort/i.test(error.message,));
}

function isLoopbackOrigin(origin: string,): boolean {
  try {
    const url = new URL(origin,);
    const host = url.hostname.toLowerCase();
    return (url.protocol === "http:" || url.protocol === "https:") &&
      (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]");
  } catch {
    return false;
  }
}

/**
 * Stream one file from a model source, following only same-provider redirects.
 * @param url - canonical resolve URL
 * @param source - the model source (host policy and auth host)
 * @param token - source credential (sent only to the auth host)
 * @param signal - cancellation
 * @param fetchImpl - transport seam
 * @returns the successful live response
 * @throws {Error} On a disallowed host, a non-OK status or too many redirects
 */
async function openSourceStream(
  url: string,
  source: ModelSource,
  token: string | undefined,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch | undefined,
): Promise<Response> {
  let target = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(target,);
    const allowedOrigin = source.endpoint;
    if (allowedOrigin !== undefined) {
      const sameConfiguredOrigin = parsed.origin === allowedOrigin && isLoopbackOrigin(allowedOrigin,);
      if (!sameConfiguredOrigin || !source.isAllowedHost(parsed.hostname,)) {
        throw new Error(`refusing non-${source.hostLabel} host ${parsed.hostname}`,);
      }
    } else if (parsed.protocol !== "https:" || !source.isAllowedHost(parsed.hostname,)) {
      throw new Error(`refusing non-${source.hostLabel} host ${parsed.hostname}`,);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS,);
    const hopSignal = signal ? AbortSignal.any([signal, controller.signal,],) : controller.signal;
    let result: FetchResult<Response>;
    try {
      result = await safeFetch<Response>(target, {
        method: "GET",
        // The credential belongs to the source auth host only; CDN hops
        // carry their own signed URL and must never see it.
        headers: source.isAuthHost(parsed.hostname,) && token ? { authorization: `Bearer ${token}`, } : {},
        stream: true,
        redirect: "manual",
        handle401: false,
        signal: hopSignal,
        proxy: proxyForUrl(target,),
        ...(fetchImpl ? { fetchImpl, } : {}),
      },);
    } finally {
      clearTimeout(timer,);
    }

    if (!result.ok) {
      // safeFetch treats a 3xx as not ok, so the redirect hop is read here.
      if (result.status !== undefined && result.status >= 300 && result.status < 400) {
        const location = result.headers?.get("location",);
        if (!location) { throw new Error("redirect without a location",); }
        target = new URL(location, target,).toString();
        continue;
      }

      if (result.status === undefined) { throw result.error; }
      throw new Error(`${source.hostLabel} download failed [${result.status}]`,);
    }

    return result.data;
  }

  throw new Error("too many redirects",);
}

/**
 * @param path - existing file
 * @returns its SHA-256 hex digest
 */
async function hashFile(path: string,): Promise<string> {
  const hash = createHash("sha256",);
  for await (const chunk of fs.createReadStream(path,)) { hash.update(chunk as Buffer,); }
  return hash.digest("hex",);
}

/**
 * Download one planned file.
 * @param ctx - shared job context
 * @param file - the planned file
 * @param bytesBefore - bytes already written by earlier files
 * @param completedFiles - files finished before this one
 * @returns the outcome, or a failure value
 */
async function downloadOne(
  ctx: DownloadContext,
  file: DirectDownloadFile,
  bytesBefore: number,
  completedFiles: number,
): Promise<{ ok: true; outcome: DirectDownloadFileOutcome } | { ok: false; error: string; cancelled: boolean }> {
  let safePath: string;
  try {
    safePath = assertHfRepoPath(file.path,);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "unsafe path", cancelled: false, };
  }

  const finalPath = resolve(ctx.destinationDir, safePath,);
  if (!isInside(ctx.destinationDir, finalPath,)) {
    return { ok: false, error: `destination escapes the models root: ${safePath}`, cancelled: false, };
  }

  const existing = await fsPromises.stat(finalPath,).catch(() => undefined);
  if (existing?.isFile()) {
    const digest = await hashFile(finalPath,);
    if (file.sha256 !== undefined && digest === file.sha256) {
      return { ok: true, outcome: { path: safePath, state: "skipped", bytes: existing.size, sha256: digest, }, };
    }

    if (!ctx.overwrite) {
      return { ok: false, error: `destination exists and does not match: ${safePath}`, cancelled: false, };
    }
  }

  await fsPromises.mkdir(dirname(finalPath,), { recursive: true, },);
  const tempPath = `${finalPath}.part-${randomUUID()}`;

  const maxAttempts = ctx.source.openFile ? 2 : 1; // ponytail: reopen once for signed-URL expiry (e.g. HB 403 mid-stream)
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const handle = await fsPromises.open(tempPath, "w",);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      let response: Response;
      let onVerified: (() => Promise<void>) | undefined;
      if (ctx.source.openFile) {
        const opened = await ctx.source.openFile({
          repo: ctx.repo,
          revision: ctx.revision,
          path: safePath,
          ...(ctx.token !== undefined ? { token: ctx.token, } : {}),
          ...(ctx.signal !== undefined ? { signal: ctx.signal, } : {}),
          ...(ctx.fetchImpl !== undefined ? { fetchImpl: ctx.fetchImpl, } : {}),
        },);

        response = opened.response;
        onVerified = opened.onVerified;
      } else {
        response = await openSourceStream(
          ctx.source.resolveUrl(ctx.repo, ctx.revision, safePath,),
          ctx.source,
          ctx.token,
          ctx.signal,
          ctx.fetchImpl,
        );
      }

      reader = response.body?.getReader();
      if (!reader) { throw new Error("response has no body",); }

      const hash = createHash("sha256",);
      let bytes = 0;
      while (true) {
        if (ctx.signal?.aborted) { throw new DOMException("Aborted", "AbortError",); }
        const { done, value, } = await reader.read();
        if (done) { break; }
        bytes += value.byteLength;
        if (bytes > ctx.maxFileBytes) { throw new Error(`file exceeds the size limit: ${safePath}`,); }
        if (bytesBefore + bytes > ctx.maxTotalBytes) {
          throw new Error(`job exceeds the total size limit: ${safePath}`,);
        }

        hash.update(value,);
        await handle.write(value,);
        ctx.onProgress?.({
          file: safePath,
          fileBytes: bytes,
          ...(file.sizeBytes !== undefined ? { fileTotalBytes: file.sizeBytes, } : {}),
          completedFiles,
          totalFiles: ctx.totalFiles,
          totalBytes: bytesBefore + bytes,
        },);
      }

      await handle.close();
      const digest = hash.digest("hex",);
      if (file.sizeBytes !== undefined && bytes !== file.sizeBytes) {
        throw new Error(`size mismatch for ${safePath}: expected ${file.sizeBytes}, got ${bytes}`,);
      }

      if (file.sha256 !== undefined && digest !== file.sha256) {
        throw new Error(`sha256 mismatch for ${safePath}: expected ${file.sha256}, got ${digest}`,);
      }

      await fsPromises.rename(tempPath, finalPath,);
      if (onVerified) { await onVerified(); }
      return { ok: true, outcome: { path: safePath, state: "downloaded", bytes, sha256: digest, }, };
    } catch (error) {
      await reader?.cancel().catch(() => undefined);
      await handle.close().catch(() => undefined);
      const cancelled = isAbort(error, ctx.signal,);
      const retriable = !cancelled && attempt + 1 < maxAttempts;
      await fsPromises.rm(tempPath, { force: true, },);
      if (retriable) { continue; }
      return {
        ok: false,
        error: cancelled ? "cancelled" : (error instanceof Error ? error.message : String(error,)),
        cancelled,
      };
    }
  }

  await fsPromises.rm(tempPath, { force: true, },);
  return { ok: false, error: "download failed", cancelled: false, };
}

/**
 * Download the planned files into the destination directory.
 * @param opts - repo coordinates, planned files, destination and caps
 * @returns the finished files, or a failure/cancellation value
 */
export async function downloadSourceFiles(opts: DirectDownloadOptions,): Promise<DirectDownloadResult> {
  const sourceId = opts.source ?? "huggingface";
  const source = sourceId === "huggingface" && opts.hfEndpoint
    ? createHuggingFaceSource({ endpoint: opts.hfEndpoint, },)
    : getModelSource(sourceId,);

  if (source.id === "openface") {
    return {
      ok: false,
      error: `${OPENFACE_MANIFEST_ONLY_NOTE}; ${OPENFACE_HANDOFF_NOTE}`,
      cancelled: false,
      files: [],
      totalBytes: 0,
    };
  }

  const destinationDir = resolve(opts.destinationDir,);
  await fsPromises.mkdir(destinationDir, { recursive: true, },);
  let revision: string;
  try {
    revision = source.normalizeRevision(opts.revision,);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "invalid revision",
      cancelled: false,
      files: [],
      totalBytes: 0,
    };
  }

  const ctx: DownloadContext = {
    source,
    repo: opts.repo,
    revision,
    destinationDir,
    overwrite: opts.overwrite ?? false,
    maxFileBytes: opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
    maxTotalBytes: opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
    totalFiles: opts.files.length,
    ...(opts.token !== undefined ? { token: opts.token, } : {}),
    ...(opts.signal !== undefined ? { signal: opts.signal, } : {}),
    ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl, } : {}),
    ...(opts.onProgress !== undefined ? { onProgress: opts.onProgress, } : {}),
  };

  const planned = opts.files.reduce((sum, file,) => sum + (file.sizeBytes ?? 0), 0,);
  if (planned > ctx.maxTotalBytes) {
    return {
      ok: false,
      error: `planned size ${planned} exceeds the total limit ${ctx.maxTotalBytes}`,
      cancelled: false,
      files: [],
      totalBytes: 0,
    };
  }

  const files: DirectDownloadFileOutcome[] = [];
  let totalBytes = 0;
  for (const file of opts.files) {
    if (opts.signal?.aborted) {
      return { ok: false, error: "cancelled", cancelled: true, files, totalBytes, };
    }

    const result = await downloadOne(ctx, file, totalBytes, files.length,);
    if (!result.ok) {
      return { ok: false, error: result.error, cancelled: result.cancelled, files, totalBytes, };
    }

    files.push(result.outcome,);
    totalBytes += result.outcome.bytes;
  }

  return { ok: true, files, totalBytes, };
}
