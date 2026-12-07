// size-allow: 270
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Safe fetch — universal fetch wrapper with timeout, safe JSON, and Result type.
 *
 * Designed to be compatible with the existing `feFetch` frontend utility while
 * also working on the backend (Node.js/Bun server-side).
 */
import type { JsonResult, } from "../safe-json";
import { jsonStringifyOr, safeJsonParse, safeJsonStringify, } from "../safe-json";
import { DEFAULT_MAX_SIZE, DEFAULT_TIMEOUT, } from "./constants";
import { buildAuthHeaders, } from "./headers";
import type { FetchAuth, FetchFailure, FetchResult, SafeFetchOptions, } from "./types";

/**
 * Fetch with safety guarantees: timeout, safe JSON, Result type, size limits.
 *
 * Never throws — returns a discriminated union. Network errors, timeouts,
 * and JSON parse failures are captured in the `error` field.
 *
 * Compatible with `feFetch` — pass `auth` config to get the same CSRF +
 * bearer token injection behavior, or omit for raw fetch with safety.
 * @param url - URL to fetch
 * @param options - Fetch options with safety extensions
 * @param external
 * @param timeoutSignal
 * @returns FetchResult with parsed data or error
 */
function combineSignals(external: AbortSignal | undefined, timeoutSignal: AbortSignal,): AbortSignal {
  if (!external) { return timeoutSignal; }
  const combined = new AbortController();
  if (external.aborted) { combined.abort(); }
  else {
    const onExternalAbort = (): void => combined.abort();
    external.addEventListener("abort", onExternalAbort, { once: true, },);
    // Drop the external listener when the timeout fires first, so a shared
    // long-lived external signal does not accumulate permanent listeners.
    timeoutSignal.addEventListener("abort", () => external.removeEventListener("abort", onExternalAbort,), {
      once: true,
    },);
  }

  if (timeoutSignal.aborted) { combined.abort(); }
  else { timeoutSignal.addEventListener("abort", () => combined.abort(), { once: true, },); }

  return combined.signal;
}

/**
 * Serialize a request body: strings pass through (avoids double-serialization),
 * other values are JSON-stringified. Returns undefined for null bodies or
 * when stringification fails.
 * @param body
 */
function serializeBody(body: unknown,): BodyInit | undefined {
  if (body === undefined || body === null) { return undefined; }
  if (
    typeof body === "string" ||
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof URLSearchParams ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body,)
  ) {
    // ArrayBuffer.isView narrows to ArrayBufferView<ArrayBufferLike>, which the
    // DOM BodyInit union does not accept; the value is a valid body at runtime.
    return body as unknown as BodyInit;
  }

  const jsonResult = safeJsonStringify(body,);
  return jsonResult.ok ? jsonResult.value : undefined;
}

/**
 * Merge auth headers with caller headers and set Content-Type for JSON bodies.
 * @param provided - caller-provided HeadersInit
 * @param auth - auth config (bearer/CSRF) to inject
 * @param serializedBody - serialized body (drives Content-Type decision)
 * @returns merged `Headers` instance with auth + content-type applied.
 */
function buildRequestHeaders(
  provided: HeadersInit | undefined,
  auth: FetchAuth | undefined,
  serializedBody: string | BodyInit | undefined,
): Headers {
  const headers = new Headers(provided ?? {},);
  const authHeaders = buildAuthHeaders(auth,);
  for (const [key, value,] of Object.entries(authHeaders,)) {
    headers.set(key, value,);
  }

  // Only a JSON-stringified body should carry the JSON content-type. Native
  // bodies (FormData/Blob) already set their own multipart/content-type and
  // must not be overridden.
  if (typeof serializedBody === "string" && !headers.has("Content-Type",)) {
    headers.set("Content-Type", "application/json",);
  }

  return headers;
}

/**
 * Read a response body incrementally under a byte budget. `response.text()`
 * buffers an arbitrarily large (chunked or gzip/br) body before the size
 * check could run; this cancels the stream the moment the cap is exceeded so
 * the oversized body is never fully buffered.
 * @param response - the live response whose body is read
 * @param maxSize - the maximum accepted body size in bytes
 * @returns The decoded text, or null when the body exceeded `maxSize`
 * @throws when the body stream itself fails (caller decides the fallback)
 */
async function readTextCapped(response: Response, maxSize: number,): Promise<string | null> {
  const body = response.body;
  if (!body) { return ""; }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    total += value.byteLength;
    if (total > maxSize) {
      try {
        await reader.cancel("response body exceeded maxSize",);
      } catch {
        // Cancel is best-effort: the size error below is what matters.
      }
      return null;
    }

    text += decoder.decode(value, { stream: true, },);
  }

  text += decoder.decode();
  return text;
}

/**
 * Read a failed response's body for the error: parsed JSON when the content
 * type says JSON, otherwise the raw text.
 *
 * Bounded by `maxSize`, and a read that fails yields `undefined` — the error
 * then keeps its transport message and the caller falls back to it.
 * @param response - the failed response
 * @param maxSize - the body size limit
 * @returns the body, or undefined when it could not be read
 */
async function readErrorBody(response: Response, maxSize: number,): Promise<unknown> {
  try {
    const text = await readTextCapped(response, maxSize,);
    if (text === null) { return undefined; }

    const contentType = response.headers.get("content-type",) ?? "";
    if (contentType.includes("json",)) {
      try {
        return JSON.parse(text,) as unknown;
      } catch {
        return text;
      }
    }

    return text;
  } catch {
    return undefined;
  }
}
/**
 * Render a safeFetch error body the way the old `await response.text()` did.
 * @param error - safeFetch rejection carrying the server's error body
 * @param fallback - returned when the body could not be read
 * @returns the body text, or `fallback` when it could not be read
 */
export function errorDetail(error: Error, fallback: string,): string {
  const bodyValue: unknown = "body" in error ? error.body : undefined;
  if (typeof bodyValue === "string") { return bodyValue; }
  if (bodyValue !== undefined) { return jsonStringifyOr(bodyValue, fallback,); }
  return fallback;
}

/**
 * @param url - URL to fetch
 * @param options - Fetch options with safety extensions (timeout, maxSize, auth, etc.)
 * @returns `Promise<FetchResult<T>>` — discriminated `{ ok, data, status, headers }` or `{ ok, error, status, headers }`.
 */
export async function safeFetch<T = unknown,>(
  url: string,
  options: SafeFetchOptions = {},
): Promise<FetchResult<T>> {
  const {
    body,
    timeout = DEFAULT_TIMEOUT,
    maxSize = DEFAULT_MAX_SIZE,
    signal: externalSignal,
    parseJson = true,
    stream = false,
    includeErrorBody = false,
    auth,
    handle401 = true,
    onAuthError,
    redirect,
    fetchImpl,
    ...fetchOptions
  } = options;

  // Streams (SSE, downloads) must not be aborted by the response timeout — the
  // body stays open for the stream duration. Only arm the timeout for bounded
  // requests; a caller-supplied external signal still cancels a stream.
  const controller = stream ? undefined : new AbortController();
  // N20: distinguish an external abort from our own timeout so callers can
  // tell "user cancelled" apart from "request timed out".
  let timedOut = false;
  const timeoutId = stream ? undefined : setTimeout(() => {
    timedOut = true;
    controller!.abort();
  }, timeout,);

  const combinedSignal = stream
    ? externalSignal
    : combineSignals(externalSignal, controller!.signal,);

  try {
    const serializedBody = serializeBody(body,);
    if (body !== undefined && body !== null && serializedBody === undefined) {
      return { ok: false, error: new Error("body serialization failed",), };
    }

    const headers = buildRequestHeaders(fetchOptions.headers, auth, serializedBody,);

    const impl = fetchImpl ?? fetch;
    const response = await impl(url, {
      ...fetchOptions,
      body: serializedBody,
      signal: combinedSignal,
      headers,
      ...(redirect === undefined ? {} : { redirect, }),
    },);

    // Handle 401 — mirrors feFetch's redirect behavior
    if (handle401 && response.status === 401) {
      onAuthError?.();
      return {
        ok: false,
        error: new Error("Unauthorized",),
        status: 401,
        headers: response.headers,
      };
    }

    // Check response size before reading body (bounded requests only). Stream
    // mode hands the body back unconsumed, so the caller — not the wrapper —
    // owns size limits; maxSize is a buffering guard and has no meaning there.
    // ponytail: tolerate headerless Response fakes in unit stubs.
    const contentLength = response.headers?.get?.("content-length",);
    if (!stream && contentLength) {
      const size = Number(contentLength,);
      if (!Number.isNaN(size,) && size > maxSize) {
        return {
          ok: false,
          error: new Error(`Response too large: ${size} bytes (max: ${maxSize})`,),
          status: response.status,
          headers: response.headers,
        };
      }
    }

    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}: ${response.statusText}`,);
      // The caller's own reason for the refusal lives in the body, so a
      // caller that asked for it gets it on the error. Opt-in: reading a
      // failed response's body costs memory, and only a caller that shows the
      // server's reason needs it. Error bodies are buffered even in stream
      // mode: the error path never hands back the live Response, so nothing
      // the caller owns is consumed.
      if (includeErrorBody) {
        const body = await readErrorBody(response, maxSize,);
        if (body !== undefined) { (error as FetchFailure).body = body; }
      }

      return {
        ok: false,
        error,
        status: response.status,
        headers: response.headers,
      };
    }

    // Streaming mode: hand back the live Response (body unconsumed) so the
    // caller can read incrementally. No timeout was armed for this request.
    if (stream) {
      return { ok: true, data: response as unknown as T, status: response.status, headers: response.headers, };
    }

    // Read and optionally parse body — incrementally under maxSize, so a
    // headerless/chunked/gzip body is cancelled mid-stream once it exceeds
    // the cap instead of being buffered in full.
    if (parseJson) {
      const text = await readTextCapped(response, maxSize,);
      if (text === null) {
        return {
          ok: false,
          error: new Error(`Response body too large: over ${maxSize} bytes (max: ${maxSize})`,),
          status: response.status,
          headers: response.headers,
        };
      }

      const jsonResult: JsonResult<T> = safeJsonParse<T>(text,);
      if (!jsonResult.ok) {
        return {
          ok: false,
          error: jsonResult.error,
          status: response.status,
          headers: response.headers,
        };
      }

      return { ok: true, data: jsonResult.value, status: response.status, headers: response.headers, };
    }

    // Return raw text (same incremental cap as the JSON path)
    const text = await readTextCapped(response, maxSize,);
    if (text === null) {
      return {
        ok: false,
        error: new Error(`Response body too large: over ${maxSize} bytes (max: ${maxSize})`,),
        status: response.status,
        headers: response.headers,
      };
    }

    return { ok: true, data: text as unknown as T, status: response.status, headers: response.headers, };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error,),);
    if (err.name === "AbortError") {
      // N20: only report a timeout when OUR timer fired; an external
      // abort (caller-supplied signal) is a cancellation, not a timeout.
      if (timedOut) {
        return { ok: false, error: new Error(`Request timed out after ${timeout}ms`,), };
      }

      return { ok: false, error: new Error("Request aborted",), };
    }

    return { ok: false, error: err, };
  } finally {
    clearTimeout(timeoutId,);
  }
}
/**
 * Per-request proxy bypass for a URL: false for loopback hosts
 * (127.0.0.1, localhost, ::1) so local legs never leave the machine via a
 * proxy, undefined otherwise (remote legs keep the default). Unparseable
 * input yields undefined. Pure: safe to call at every loopback call site.
 */
export function proxyForUrl(url: string,): false | undefined {
  let hostname: string;
  try {
    hostname = new URL(url,).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  const host = hostname.endsWith(".",) ? hostname.slice(0, -1,) : hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return false;
  }
  return undefined;
}
