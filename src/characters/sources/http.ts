// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/characters/sources/http.ts
//
// Shared HTTP helpers for character sources: status-carrying errors,
// Retry-After parsing, download caps, and PNG magic. Used by the chub
// and charavault adapters behind ProviderRateLimiter and safeFetch.

import { parseExpiryMs, } from "../../utils/date";

interface StatusError extends Error {
  status?: number;
  retryAfterMs?: number;
}

export const TIMEOUT_MS = 15_000;
export const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
export const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,];

/** Parse a Retry-After header (delta-seconds or HTTP-date) into milliseconds. */
function retryAfterMsFrom(headers: Headers | undefined,): number | undefined {
  const raw = headers?.get?.("retry-after",);
  if (!raw) { return undefined; }
  const seconds = Number(raw,);
  if (Number.isFinite(seconds,) && seconds >= 0) { return Math.round(seconds * 1000,); }
  const at = parseExpiryMs(raw,);

  return at === null ? undefined : Math.max(0, at - Date.now(),);
}

/** Error carrying status/retryAfterMs so ProviderRateLimiter can classify it. */
export function httpError(message: string, status: number | undefined, headers: Headers | undefined,): StatusError {
  const error = new Error(message,) as StatusError;
  if (status !== undefined) { error.status = status; }
  const retryAfterMs = retryAfterMsFrom(headers,);
  if (retryAfterMs !== undefined) { error.retryAfterMs = retryAfterMs; }
  return error;
}

type FetchFailureLike = { error: Error; status?: number; headers?: Headers };

/** Build the right error for a failed safeFetch result (status-carrying when HTTP). */
export function fetchFailure(result: FetchFailureLike,): Error {
  return result.status === undefined
    ? result.error
    : httpError(result.error.message, result.status, result.headers,);
}

export function clampInt(value: number | undefined, fallback: number, min: number, max: number,): number {
  if (value === undefined || !Number.isFinite(value,)) { return fallback; }
  return Math.min(max, Math.max(min, Math.floor(value,),),);
}

/** Read a streamed response body under a hard byte cap; cancels past the cap. */
export async function readCapped(
  response: Response,
  source: string,
  label: string,
  maxBytes: number = MAX_DOWNLOAD_BYTES,
): Promise<Buffer> {
  const declared = Number(response.headers?.get?.("content-length",),);
  if (Number.isFinite(declared,) && declared > maxBytes) {
    throw new Error(`${label} download from ${source} exceeds ${maxBytes} bytes`,);
  }

  const body = response.body as ReadableStream<Uint8Array> | null;
  if (body === null || typeof body.getReader !== "function") {
    const bytes = Buffer.from(await response.arrayBuffer(),);
    if (bytes.byteLength > maxBytes) {
      throw new Error(`${label} download from ${source} exceeds ${maxBytes} bytes`,);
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
      throw new Error(`${label} download from ${source} exceeds ${maxBytes} bytes`,);
    }

    chunks.push(value,);
  }

  return Buffer.concat(chunks.map((chunk,) => Buffer.from(chunk,)), total,);
}
