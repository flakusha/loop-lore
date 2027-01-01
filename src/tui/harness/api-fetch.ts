// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness TUI fetch seam: the injectable transport, the raw/public result
 * shapes and the GET/POST primitives the route functions build on.
 */
import { jsonParseOr, jsonStringifyOr, safeFetch as _realFetch, } from "../../utils";

/**
 * Discriminated result for harness API calls. Named `HarnessFetchResult` so it
 * does not collide with the server's run-result union re-exported by ./types.
 */
export type HarnessFetchResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };
let _fetch = _realFetch;

export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** The raw result of a harness API call, before the public shape is derived. */
type RawFetchResult<T,> = { ok: boolean; data?: T; error?: Error; serverMessage?: string; status?: number };

export function buildResult<T,>(result: RawFetchResult<T>,): HarnessFetchResult<T> {
  if (!result.ok) {
    if (result.status === 403) {
      return { ok: false, error: "admin only", status: 403, };
    }

    // The harness runtime may not be composed at all (ACP integration
    // disabled); the server's message wins when it sent one.
    if (result.status === 503) {
      return { ok: false, error: result.serverMessage ?? "harness runtime not composed", status: 503, };
    }

    // The server's message says WHY (the ask is gone, the harness refused the
    // decision); the transport error and then the status are the fallbacks.
    return {
      ok: false,
      error: result.serverMessage ?? result.error?.message ?? `HTTP ${result.status}`,
      status: result.status,
    };
  }

  return { ok: true, data: result.data as T, };
}

export async function doFetch<T,>(
  url: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<T>> {
  const result = await _fetch<T>(url, {
    method: "GET",
    auth: sessionToken ? { sessionToken, } : undefined,
    handle401: false,
  },);

  return buildResult(result,);
}

/**
 * GET a plain-text body (the Prometheus metrics exposition is not JSON).
 * @param url - the endpoint
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the raw text
 */
export async function doFetchText(
  url: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<string>> {
  const result = await _fetch<string>(url, {
    method: "GET",
    auth: sessionToken ? { sessionToken, } : undefined,
    handle401: false,
    parseJson: false,
  },);

  return buildResult(result,);
}

/**
 * Post/put/delete JSON and keep the server's message.
 * @param url - the endpoint
 * @param sessionToken - admin session token
 * @param body - optional JSON body; decisions post none
 * @param method - POST for decisions/enqueue/cancel, PUT for settings edits,
 *   DELETE for profile removal
 * @returns the raw fetch result: the body on success, the message on failure
 */
export async function postAction<T,>(
  url: string,
  sessionToken: string | undefined,
  body?: unknown,
  method: "POST" | "PUT" | "DELETE" = "POST",
): Promise<RawFetchResult<T>> {
  let response: Response;
  let text: string;
  try {
    // eslint-disable-next-line no-restricted-syntax -- raw Response: safeFetch drops the error body for non-2xx.
    response = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}`, } : {}),
      },
      body: body === undefined ? undefined : jsonStringifyOr(body,),
      signal: AbortSignal.timeout(30000,),
    },);

    text = await response.text();
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error : new Error(String(error,),), };
  }

  if (!response.ok) {
    // The error body carries the server's message (src/routes/http-utils/errors.ts:57).
    const message = bodyObject(text,)?.["error"];
    const serverMessage = typeof message === "string" ? message : undefined;
    return {
      ok: false,
      error: new Error(serverMessage ?? `HTTP ${response.status}`,),
      serverMessage,
      status: response.status,
    };
  }

  const parsed = bodyObject(text,);
  return { ok: true, data: (parsed ?? {}) as T, status: response.status, };
}

/**
 * The response body as an object, when it is one.
 * @param text - the raw response body
 * @returns the body, or null when it is not a JSON object (a literal `null`,
 *   a bare scalar, or a body that is not JSON at all).
 */
function bodyObject(text: string,): Record<string, unknown> | null {
  const parsed = jsonParseOr<unknown>(text, null,);
  if (typeof parsed !== "object" || parsed === null) { return null; }

  return parsed as Record<string, unknown>;
}
