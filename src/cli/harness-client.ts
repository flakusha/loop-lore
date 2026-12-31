// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared option types, fetch seam and authenticated JSON call for the
 * headless `lolo harness` client (split from harness.ts to keep both files
 * under the repository file-size budget).
 */

import { readSessionToken, } from "../auth/session-token";
import { safeJsonParse, safeJsonStringify, } from "../utils";
import { resolveApiBase, } from "../utils/api-base";
import type { HeadlessResult, } from "./headless";

const DEFAULT_API_BASE = process.env.LOOP_LORE_API_BASE_URL ?? "http://localhost:3000";

/** Optional API base and explicit token (stored session token otherwise). */
export interface HarnessOptions {
  apiBase?: string;
  token?: string;
  /** Per-request abort timeout in milliseconds (default 30_000). */
  timeoutMs?: number;
}

/** Optional query values for the run and queue listings. */
export interface HarnessListOptions extends HarnessOptions {
  limit?: string;
  batchId?: string;
  taskType?: string;
  result?: string;
  turnId?: string;
  model?: string;
  profile?: string;
  status?: string;
}

/** Mutation target; the CLI gate for `--yes` lives in bin/lolo.ts. */
export interface HarnessTargetOptions extends HarnessOptions {
  id: string;
}

type FetchFn = typeof fetch;
let _fetch: FetchFn = fetch;

/**
 * Swap the HTTP client (tests only).
 * @param fn - replacement for global fetch.
 */
export function setHarnessFetch(fn: FetchFn,): void {
  _fetch = fn;
}

/**
 * One authenticated call. Error text comes from the server body; the token is
 * never echoed back.
 * @param path - versioned API path, including any query.
 * @param options - base/token overrides.
 * @param method - HTTP method.
 * @param body - optional JSON body.
 * @returns the parsed result envelope.
 */
function authHeaders(options: HarnessOptions, accept: string,): Record<string, string> {
  const token = options.token ?? readSessionToken();
  const headers: Record<string, string> = { Accept: accept, };
  if (token) { headers.Authorization = `Bearer ${token}`; }
  return headers;
}

/** Error arm for a non-2xx response; server text wins over the HTTP status. */
async function responseError(
  response: Response,
): Promise<{ ok: false; error: string; status?: number }> {
  const text = await response.text().catch(() => "");
  const parsed = safeJsonParse<{ error?: string }>(text,);
  return {
    ok: false,
    error: parsed.ok && parsed.value.error ? parsed.value.error : `HTTP ${response.status}`,
    status: response.status,
  };
}

/** Send one authenticated request; non-2xx answers become an error arm. */
async function request(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: unknown,
): Promise<{ ok: true; response: Response } | { ok: false; error: string; status?: number }> {
  const headers = authHeaders(options, "application/json",);
  if (body !== undefined) { headers["Content-Type"] = "application/json"; }

  let serializedBody: string | undefined;
  if (body !== undefined) {
    const serialized = safeJsonStringify(body,);
    if (!serialized.ok) { return { ok: false, error: serialized.error.message, }; }
    serializedBody = serialized.value;
  }

  let response: Response;
  try {
    response = await _fetch(`${resolveApiBase(DEFAULT_API_BASE, options.apiBase,)}${path}`, {
      method,
      headers,
      body: serializedBody,
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000,),
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  if (!response.ok) { return responseError(response,); }
  return { ok: true, response, };
}

/**
 * Open an authenticated SSE stream. The caller owns the abort signal and its
 * timeout; no request timeout is added here.
 * @param path - versioned API path, including any query.
 * @param options - base/token overrides plus the caller's abort signal.
 * @returns the raw streaming response or the server error arm.
 */
export async function openHarnessStream(
  path: string,
  options: HarnessOptions & { signal?: AbortSignal },
): Promise<{ ok: true; response: Response } | { ok: false; error: string; status?: number }> {
  let response: Response;
  try {
    response = await _fetch(`${resolveApiBase(DEFAULT_API_BASE, options.apiBase,)}${path}`, {
      method: "GET",
      headers: authHeaders(options, "text/event-stream",),
      signal: options.signal,
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  if (!response.ok) { return responseError(response,); }
  return { ok: true, response, };
}

export async function call<T,>(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
): Promise<HeadlessResult<T>> {
  const sent = await request(path, options, method, body,);
  if (!sent.ok) { return sent; }

  const text = await sent.response.text().catch(() => "");
  const parsed = safeJsonParse<T>(text,);
  return parsed.ok
    ? { ok: true, data: parsed.value, }
    : { ok: false, error: "Response body is not valid JSON", status: sent.response.status, };
}

/**
 * One authenticated call returning the raw body text (e.g. Prometheus metrics).
 * @param path - request path.
 * @param options - token/base resolution.
 * @param method - HTTP method.
 * @param body - optional JSON body.
 * @returns the body text or the server error.
 */
export async function callText(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" | "PUT" = "GET",
  body?: unknown,
): Promise<HeadlessResult<string>> {
  const sent = await request(path, options, method, body,);
  if (!sent.ok) { return sent; }

  const text = await sent.response.text().catch(() => "");
  return { ok: true, data: text, };
}
