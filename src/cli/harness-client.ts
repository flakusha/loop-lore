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
export async function call<T,>(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" | "PUT" = "GET",
  body?: unknown,
): Promise<HeadlessResult<T>> {
  const token = options.token ?? readSessionToken();
  const headers: Record<string, string> = { Accept: "application/json", };
  if (token) { headers.Authorization = `Bearer ${token}`; }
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
      signal: AbortSignal.timeout(30_000,),
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const parsed = safeJsonParse<{ error?: string }>(text,);
    return {
      ok: false,
      error: parsed.ok && parsed.value.error ? parsed.value.error : `HTTP ${response.status}`,
      status: response.status,
    };
  }

  const parsed = safeJsonParse<T>(text,);
  return parsed.ok
    ? { ok: true, data: parsed.value, }
    : { ok: false, error: "Response body is not valid JSON", status: response.status, };
}
