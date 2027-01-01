// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── HTTP primitives for the LibreTranslate provider ───────
//
// Requests a LibreTranslate instance (`POST /translate`, `GET /languages`).
// Auth is the optional `api_key` body field (many instances run without a
// key). Mirrors the anthropic/ http module.

import { safeFetch, safeJsonStringify, safeResponseJson, } from "../../../utils";
import { combineAbortSignals, harvestRateLimitHeaders, makeHandleErrorResponse, } from "../http-shared";
import { withProviderRetry, } from "../retry";
import type { LibreTranslateState, } from "./types";

/**
 * Perform a request against a LibreTranslate instance.
 * @param state - Provider state (baseUrl, key, headers)
 * @param url - Full request URL (e.g. `${baseUrl}/translate`)
 * @param body - JSON request body (POST when present, GET when absent)
 * @param signal - Caller abort signal
 * @param apiKeyOverride - Per-request key override (BYO support)
 * @returns {Promise<Response>}
 */
export async function fetchRaw(
  state: LibreTranslateState,
  url: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
  apiKeyOverride?: string,
): Promise<Response> {
  const apiKey = apiKeyOverride ?? state.apiKey;
  const controller = new AbortController();
  const combinedSignal = signal ? combineAbortSignals(signal, controller.signal,) : controller.signal;
  const timeoutId = setTimeout(() => controller.abort(), state.timeout,);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...state.headers,
  };

  try {
    const serializedBody = body
      ? safeJsonStringify(apiKey ? { ...body, api_key: apiKey, } : body,)
      : undefined;

    const result = await safeFetch<Response>(url, {
      method: serializedBody ? "POST" : "GET",
      headers,
      body: serializedBody?.ok ? serializedBody.value : undefined,
      signal: combinedSignal,
      stream: true,
      includeErrorBody: true,
      handle401: false,
    },);

    if (result.ok) {
      harvestRateLimitHeaders(state.name, result.data.headers,);
      return result.data;
    }

    if (result.status === undefined) {
      // Network failure or abort: fetch used to reject here. Preserve the
      // throw (and the AbortError shape the retry policy classifies on).
      // Restore the AbortError shape the retry policy classifies on: an
      // aborted signal, safeFetch's own timeout, or an impl-thrown
      // AbortError (surfaced as "Request aborted"). Anything else is a raw
      // network failure and stays retryable.
      const aborted = combinedSignal?.aborted ||
        result.error.message === "Request aborted" ||
        result.error.message.startsWith("Request timed out",);

      if (aborted) { throw new DOMException("Aborted", "AbortError",); }
      throw result.error;
    }

    // HTTP error status: rebuild the Response the callers map, with the
    // provider's own error body round-tripped through safeFetch.
    const bodyValue: unknown = "body" in result.error ? result.error.body : undefined;
    const encoded = typeof bodyValue === "string" || bodyValue === undefined
      ? undefined
      : safeJsonStringify(bodyValue,);

    const bodyText = typeof bodyValue === "string"
      ? bodyValue
      : encoded?.ok
      ? encoded.value
      : result.error.message;

    harvestRateLimitHeaders(state.name, result.headers,);
    return new Response(bodyText, { status: result.status, headers: result.headers, },);
  } finally {
    clearTimeout(timeoutId,);
  }
}

/**
 * Fetch with retry for transient failures (network errors + 5xx/429).
 * @param state - Provider state
 * @param url - Full request URL
 * @param body - Request body
 * @param signal - Caller abort signal
 * @param apiKey - Per-request key override
 * @returns {Promise<unknown>} Parsed JSON body
 */
export async function fetchWithRetry(
  state: LibreTranslateState,
  url: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<unknown> {
  return await withProviderRetry(
    async () => {
      const response = await fetchRaw(state, url, body, signal, apiKey,);
      if (response.ok) {
        const parsedJson: unknown = await safeResponseJson(response,);
        if (parsedJson === null) { throw new Error("Malformed JSON response",); }
        return parsedJson;
      }

      return await handleErrorResponse(response,);
    },
    state.retries,
    signal,
  );
}

/**
 * Map a non-2xx response to the appropriate ProviderError subclass.
 * @param response - Failed HTTP response
 * @throws {ProviderError} Always — this is the throw path
 * @returns {Promise<never>}
 */
export const handleErrorResponse = makeHandleErrorResponse({
  label: "LibreTranslate",
  readMessage: (body,) => (body as { error?: string }).error,
  clientStatuses: [401, 403,],
},);
