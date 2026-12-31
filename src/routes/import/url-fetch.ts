// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/routes/import/url-fetch.ts
//
// Fetch a character card from a user-supplied URL: https-only, SSRF-guarded
// validation on every redirect hop, capped streaming read, and family
// sniffing from magic bytes (never the content-type).

import { isPrivateHost, } from "../../chat/service/link-previews";
import { safeFetch, } from "../../utils";

export interface CardFetchResult {
  bytes: Buffer;
  ext: string;
}

const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 5;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,];

/** Error carrying an HTTP status for the route layer to map verbatim. */
function statusError(message: string, status: number,): Error & { status: number } {
  return Object.assign(new Error(message,), { status, },);
}

/**
 * Validate a user-supplied import URL: https-only, length-capped, no
 * credentials, and not a private/loopback host.
 * @throws {Error} with `.status` 400 when the URL is unacceptable.
 */
export function validateImportUrl(raw: string,): URL {
  if (!raw || raw.length > MAX_URL_LENGTH) {
    throw statusError("invalid URL", 400,);
  }

  let parsed: URL;
  try {
    parsed = new URL(raw,);
  } catch {
    throw statusError("invalid URL", 400,);
  }

  if (parsed.protocol !== "https:") {
    throw statusError("only https URLs can be imported", 400,);
  }

  if (parsed.username || parsed.password) {
    throw statusError("URLs with credentials cannot be imported", 400,);
  }

  if (isPrivateHost(raw,)) {
    throw statusError("private network URLs cannot be imported", 400,);
  }

  return parsed;
}

/** Read a streamed response body under a hard byte cap; cancels past the cap.
 * @throws {Error} with `.status` 413 when the body exceeds `maxBytes`.
 */
async function readCapped(response: Response, maxBytes: number,): Promise<Buffer> {
  const declared = Number(response.headers?.get?.("content-length",),);
  if (Number.isFinite(declared,) && declared > maxBytes) {
    throw statusError(`download exceeds ${maxBytes} bytes`, 413,);
  }

  const body = response.body as ReadableStream<Uint8Array> | null;
  if (body === null || typeof body.getReader !== "function") {
    const bytes = Buffer.from(await response.arrayBuffer(),);
    if (bytes.byteLength > maxBytes) {
      throw statusError(`download exceeds ${maxBytes} bytes`, 413,);
    }

    return bytes;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw statusError(`download exceeds ${maxBytes} bytes`, 413,);
    }

    chunks.push(value,);
  }

  return Buffer.concat(chunks.map((chunk,) => Buffer.from(chunk,)), total,);
}

/** True when the sample is mostly printable text (no NULs, UTF-8 bytes allowed). */
function looksTextual(bytes: Buffer,): boolean {
  if (bytes.length === 0) { return false; }
  const sample = bytes.subarray(0, 512,);
  let printable = 0;
  for (const byte of sample) {
    if (byte === 0x00) { return false; }
    if (byte === 0x09 || byte === 0x0a || byte === 0x0d || (byte >= 0x20 && byte <= 0x7e) || byte >= 0x80) {
      printable++;
    }
  }

  return printable / sample.length >= 0.95;
}

/** Extension for a textual card, from pathname first then content-type. */
function textExt(url: URL, contentType: string,): string {
  const path = url.pathname.toLowerCase();
  if (path.endsWith(".yaml",) || path.endsWith(".yml",)) { return "yaml"; }
  if (path.endsWith(".toml",)) { return "toml"; }

  const ct = contentType.toLowerCase();
  if (ct.includes("yaml",)) { return "yaml"; }
  if (ct.includes("toml",)) { return "toml"; }

  return "json";
}

/**
 * Classify fetched bytes by magic bytes first (PNG/ZIP), then a textual
 * check. A content-type claiming an image over non-PNG bytes is rejected.
 * @throws {Error} with `.status` 415 for unsupported/binary payloads.
 */
function sniffCard(bytes: Buffer, url: URL, contentType: string,): string {
  if (bytes.length >= PNG_MAGIC.length && PNG_MAGIC.every((byte, i,) => bytes[i] === byte)) {
    return "png";
  }

  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return "charx";
  }

  if (contentType.toLowerCase().startsWith("image/",)) {
    throw statusError("unsupported media type", 415,);
  }

  if (looksTextual(bytes,)) {
    return textExt(url, contentType,);
  }

  throw statusError("unsupported media type", 415,);
}

/**
 * Fetch a character card from a URL, following at most 5 redirects with full
 * re-validation (https + private-host) on every hop before fetching it.
 * @throws {Error} with `.status` 400 (invalid/private URL), 413 (oversize),
 * 415 (unsupported payload), the upstream status for non-2xx answers, or
 * 502 for transport errors and redirect overflows.
 */
export async function fetchCardByUrl(
  raw: string,
  opts?: { fetchImpl?: typeof fetch; maxBytes?: number; timeoutMs?: number },
): Promise<CardFetchResult> {
  const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let current = validateImportUrl(raw,);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs,);
    try {
      const result = await safeFetch<Response>(current.href, {
        stream: true,
        handle401: false,
        fetchImpl: opts?.fetchImpl,
        signal: controller.signal,
        timeout: timeoutMs,
      },);

      if (!result.ok) {
        const status = result.status;
        if (status !== undefined && status >= 300 && status < 400) {
          const location = result.headers?.get("location",);
          if (!location) {
            throw statusError(`HTTP ${status}`, status,);
          }

          if (hop === MAX_REDIRECTS) {
            throw statusError("too many redirects", 502,);
          }

          // Re-validate the next hop (https + private-host) BEFORE fetching it.
          current = validateImportUrl(new URL(location, current.href,).href,);
          continue;
        }

        throw statusError(result.error.message, status ?? 502,);
      }

      const response = result.data;
      const bytes = await readCapped(response, maxBytes,);
      const contentType = response.headers?.get("content-type",) ?? "";
      return { bytes, ext: sniffCard(bytes, current, contentType,), };
    } finally {
      clearTimeout(timer,);
    }
  }

  throw statusError("too many redirects", 502,);
}
