// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 265
// Cohesive browser downloader: resume, progress, storage guard and SHA-256
// verification share one download lifecycle.

/**
 * Browser model downloader — fetch with Range resume, progress, and SHA-256
 * verification (BYOK local-models slice).
 *
 * Source of truth for integrity is the caller-supplied `expectedSha256`
 * (hex), taken from the host-published model manifest. Resume reuses a
 * previously stored prefix (see `model-storage.ts`): the downloader sends
 * `Range: bytes=<prefix>-` and appends a 206 body, or restarts when the
 * server answers 200. Anything else throws — callers fall back to retry or
 * the server provider, never to a half-verified blob.
 *
 * @module alpine/model-downloader
 */

/** Progress snapshot for download UI. */
export interface DownloadProgress {
  loadedBytes: number;
  totalBytes: number | undefined;
}

/** Options for {@link downloadModel}. */
export interface DownloadOpts {
  url: string;
  /** Expected SHA-256 (hex). Verified when present; required in production. */
  expectedSha256?: string;
  /** Expected total size. Verified when present. */
  sizeBytes?: number;
  /** Hard cap on accepted bytes (default 1 GiB). */
  maxBytes?: number;
  /** Previously stored prefix for Range resume. */
  resumeFrom?: Uint8Array;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress,) => void;
  /** Non-fatal advisory (e.g. low free space); refused downloads throw instead. */
  onWarning?: (message: string,) => void;
  /** Test seam (defaults to `navigator.storage`). */
  storage?: StorageEstimateSource | null;
  /** Test seam (defaults to global fetch). */
  fetchImpl?: typeof fetch;
  /** Test seam (defaults to global crypto.subtle). */
  subtle?: SubtleCrypto;
}

/** Default download cap: 1 GiB (largest catalog model is ~500 MB). */
export const DEFAULT_MAX_BYTES = 1_073_741_824;

/** HTTP failure or unreadable body. */
export class DownloadFailedError extends Error {
  readonly status: number;
  constructor(url: string, status: number,) {
    super(`Download failed: ${url} (${status})`,);
    this.name = "DownloadFailedError";
    this.status = status;
  }
}

/** Size or checksum mismatch — the blob MUST NOT be used. */
export class DownloadIntegrityError extends Error {
  constructor(reason: string,) {
    super(`Download integrity check failed: ${reason}`,);
    this.name = "DownloadIntegrityError";
  }
}

/** Minimal shape of `navigator.storage` used here (the DOM type is unavailable in backend builds). */
export interface StorageEstimateSource {
  estimate(): Promise<{ quota?: number; usage?: number }>;
}

/** Refuse unless free space covers the expected bytes times this margin. */
export const STORAGE_SAFETY_MARGIN = 1.1;
/** Warn when free space is below the expected bytes times this margin. */
export const STORAGE_WARN_MARGIN = 1.25;

/** Storage verdict: `insufficient` refuses, `warn` proceeds with an advisory, `ok` is quiet. */
export type StorageSpaceCheck =
  | { ok: true; level: "ok" | "warn"; availableBytes: number; requiredBytes: number }
  | { ok: false; level: "insufficient"; availableBytes: number; requiredBytes: number };

/** Free space cannot cover the download with the safety margin. */
export class InsufficientStorageError extends Error {
  readonly requiredBytes: number;
  readonly availableBytes: number;
  constructor(requiredBytes: number, availableBytes: number,) {
    super(`Not enough storage for download: need ~${requiredBytes} bytes, ~${availableBytes} available`,);
    this.name = "InsufficientStorageError";
    this.requiredBytes = requiredBytes;
    this.availableBytes = availableBytes;
  }
}

/**
 * Resolve the browser storage source, or null where the API is absent.
 * @returns `navigator.storage` when it exposes `estimate`, else null.
 */
export function resolveStorageSource(): StorageEstimateSource | null {
  if (!("navigator" in globalThis)) { return null; }
  const nav: unknown = globalThis.navigator;
  if (nav === null || typeof nav !== "object" || !("storage" in nav)) { return null; }
  const storage = nav.storage;
  if (storage === null || typeof storage !== "object" || !("estimate" in storage)) { return null; }
  if (typeof storage.estimate !== "function") { return null; }
  // Runtime-checked above; the cast only restores the erased method signature.
  return storage as StorageEstimateSource;
}

/**
 * Compare required bytes against the storage quota estimate.
 * @param requiredBytes - Extra bytes the download needs (0/unknown skips the check).
 * @param storage - Storage source; defaults to `navigator.storage`.
 * @returns Verdict; always `ok` when the estimate API is absent or fails.
 */
export async function checkStorageSpace(
  requiredBytes: number,
  storage: StorageEstimateSource | null = resolveStorageSource(),
): Promise<StorageSpaceCheck> {
  const required = Number.isFinite(requiredBytes,) && requiredBytes > 0 ? requiredBytes : 0;
  if (required === 0 || storage === null) {
    return { ok: true, level: "ok", availableBytes: Number.POSITIVE_INFINITY, requiredBytes: required, };
  }

  let estimate: { quota?: number; usage?: number };
  try {
    estimate = await storage.estimate();
  } catch {
    return { ok: true, level: "ok", availableBytes: Number.POSITIVE_INFINITY, requiredBytes: required, };
  }

  const { quota, usage, } = estimate;
  if (typeof quota !== "number" || !Number.isFinite(quota,)) {
    return { ok: true, level: "ok", availableBytes: Number.POSITIVE_INFINITY, requiredBytes: required, };
  }

  const available = quota - (typeof usage === "number" && Number.isFinite(usage,) ? usage : 0);
  if (available < required * STORAGE_SAFETY_MARGIN) {
    return { ok: false, level: "insufficient", availableBytes: Math.max(0, available,), requiredBytes: required, };
  }

  if (available < required * STORAGE_WARN_MARGIN) {
    return { ok: true, level: "warn", availableBytes: available, requiredBytes: required, };
  }

  return { ok: true, level: "ok", availableBytes: available, requiredBytes: required, };
}

/**
 * Refuse or warn before a download when free space is tight.
 * @param requiredBytes - Extra bytes needed (0/unknown is a no-op).
 * @param storage - Explicit storage seam, or undefined for `navigator.storage`.
 * @param onWarning - Advisory sink for the near-limit case.
 * @throws {InsufficientStorageError} When free space is below the safety margin.
 */
export async function ensureStorageSpace(
  requiredBytes: number,
  storage?: StorageEstimateSource | null,
  onWarning?: (message: string,) => void,
): Promise<void> {
  const space = await checkStorageSpace(requiredBytes, storage === undefined ? resolveStorageSource() : storage,);
  if (!space.ok) { throw new InsufficientStorageError(space.requiredBytes, space.availableBytes,); }
  if (space.level === "warn") {
    onWarning?.(`Low storage: need ~${space.requiredBytes} bytes, ~${space.availableBytes} available`,);
  }
}

/**
 * SHA-256 hex digest.
 * @param data - Bytes to hash.
 * @param subtle - WebCrypto provider (defaults to global).
 * @returns Lowercase hex digest.
 */
export async function sha256Hex(data: Uint8Array, subtle?: SubtleCrypto,): Promise<string> {
  const provider = subtle ?? crypto.subtle;
  const digest = await provider.digest("SHA-256", data as Uint8Array<ArrayBuffer>,);
  return Array.from(new Uint8Array(digest,), (byte,) => byte.toString(16,).padStart(2, "0",),).join("",);
}

/**
 * Parse a `Content-Range: bytes <start>-<end>/<total>` total.
 * @param header - Raw header value or null.
 * @returns Total size, or undefined when unparseable.
 */
export function parseContentRangeTotal(header: string | null,): number | undefined {
  if (!header) { return undefined; }
  const match = /bytes \d+-\d+\/(\d+)/.exec(header,);
  return match ? Number(match[1],) : undefined;
}

/**
 * Download a model blob with resume and integrity verification.
 * @param opts - URL, expectations, and seams.
 * @returns Verified bytes (prefix + fresh body).
 * @throws {DownloadFailedError} On HTTP failure.
 * @throws {DownloadIntegrityError} On size/checksum mismatch or over-cap bytes.
 */
export async function downloadModel(opts: DownloadOpts,): Promise<Uint8Array> {
  const {
    url,
    expectedSha256,
    sizeBytes,
    maxBytes = DEFAULT_MAX_BYTES,
    resumeFrom,
    signal,
    onProgress,
    onWarning,
    storage,
    fetchImpl = fetch,
    subtle,
  } = opts;

  const prefixLength = resumeFrom?.length ?? 0;
  if (sizeBytes !== undefined) {
    await ensureStorageSpace(Math.max(0, sizeBytes - prefixLength,), storage, onWarning,);
  }

  const headers: Record<string, string> = {};
  if (prefixLength > 0) { headers.Range = `bytes=${prefixLength}-`; }

  const response = await fetchImpl(url, { headers, signal, },);
  let prefix = resumeFrom ?? new Uint8Array(0,);
  if (response.status === 206) {
    // Resume accepted — total comes from Content-Range, not Content-Length.
    const total = parseContentRangeTotal(response.headers.get("Content-Range",),) ?? sizeBytes;
    const body = await readBody(response, prefixLength, maxBytes, total, onProgress,);
    prefix = concat(prefix, body,);
  } else if (response.status === 200) {
    // Server ignored Range — restart from scratch.
    prefix = new Uint8Array(0,);
    const total = contentLength(response,) ?? sizeBytes;
    prefix = await readBody(response, 0, maxBytes, total, onProgress,);
  } else if (response.status === 416 && prefixLength > 0) {
    // Prefix already covers the whole object — verify it as-is.
  } else {
    throw new DownloadFailedError(url, response.status,);
  }

  if (prefix.length > maxBytes) {
    throw new DownloadIntegrityError(`size ${prefix.length} exceeds cap ${maxBytes}`,);
  }

  if (sizeBytes !== undefined && prefix.length !== sizeBytes) {
    throw new DownloadIntegrityError(`size ${prefix.length} !== expected ${sizeBytes}`,);
  }

  if (expectedSha256 !== undefined) {
    const actual = await sha256Hex(prefix, subtle,);
    if (actual !== expectedSha256.toLowerCase()) {
      throw new DownloadIntegrityError("SHA-256 mismatch",);
    }
  }

  return prefix;
}

/**
 * @param response
 */
function contentLength(response: Response,): number | undefined {
  const raw = response.headers.get("Content-Length",);
  const parsed = raw === null ? Number.NaN : Number(raw,);
  return Number.isSafeInteger(parsed,) && parsed >= 0 ? parsed : undefined;
}

/**
 * Stream a response body with cap and progress enforcement.
 * @param response
 * @param offset
 * @param maxBytes
 * @param total
 * @param onProgress
 */
async function readBody(
  response: Response,
  offset: number,
  maxBytes: number,
  total: number | undefined,
  onProgress: DownloadOpts["onProgress"],
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let loaded = offset;
  const reader = response.body?.getReader();
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer(),);
    if (offset + whole.length > maxBytes) {
      throw new DownloadIntegrityError(`size exceeds cap ${maxBytes}`,);
    }

    onProgress?.({ loadedBytes: offset + whole.length, totalBytes: total, },);
    return whole;
  }

  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    if (value) {
      chunks.push(value,);
      loaded += value.length;
      if (loaded > maxBytes) {
        throw new DownloadIntegrityError(`size exceeds cap ${maxBytes}`,);
      }

      onProgress?.({ loadedBytes: loaded, totalBytes: total, },);
    }
  }

  return concat(new Uint8Array(0,), ...chunks,);
}

/**
 * @param parts
 */
function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part,) => sum + part.length, 0,);
  const out = new Uint8Array(total,);
  let at = 0;
  for (const part of parts) {
    out.set(part, at,);
    at += part.length;
  }

  return out;
}
