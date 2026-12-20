// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── HTTP primitives for the DeepL provider ────────────────
//
// Requests the DeepL REST API (`POST /v2/translate`, `GET /v2/languages`).
// Auth is a per-request `DeepL-Auth-Key` header (the authKey is REQUIRED —
// validated at config load). Mirrors the anthropic/ http module.

import { safeFetch, safeJsonStringify, safeResponseJson, } from "../../../utils";
import { combineAbortSignals, harvestRateLimitHeaders, makeHandleErrorResponse, } from "../http-shared";
import { withProviderRetry, } from "../retry";
import { ProviderError, } from "../types";
import type { DeepLState, } from "./types";

/**
 * Perform a request against the DeepL API.
 * @param state - Provider state (baseUrl, key, headers)
 * @param url - Full request URL (e.g. `${baseUrl}/v2/translate`)
 * @param body - JSON request body (POST when present, GET when absent)
 * @param signal - Caller abort signal
 * @param authKeyOverride - Per-request key override (BYO support)
 * @throws {ProviderError} When no auth key is configured
 * @returns {Promise<Response>}
 */
export async function fetchRaw(
  state: DeepLState,
  url: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
  authKeyOverride?: string,
): Promise<Response> {
  const authKey = authKeyOverride ?? state.apiKey;
  if (!authKey) {
    throw new ProviderError(
      "DeepL requires an auth key (configure generation.providers.deepl.authKey)",
      undefined,
      401,
      false,
    );
  }

  const controller = new AbortController();
  const combinedSignal = signal ? combineAbortSignals(signal, controller.signal,) : controller.signal;
  const timeoutId = setTimeout(() => controller.abort(), state.timeout,);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "DeepL-Auth-Key": authKey,
    ...state.headers,
  };

  try {
    const serializedBody = body ? safeJsonStringify(body,) : undefined;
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
 * @param authKey - Per-request key override
 * @returns {Promise<unknown>} Parsed JSON body
 */
export async function fetchWithRetry(
  state: DeepLState,
  url: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  authKey?: string,
): Promise<unknown> {
  return await withProviderRetry(
    async () => {
      const response = await fetchRaw(state, url, body, signal, authKey,);
      if (response.ok) {
        const json = await safeResponseJson(response,);
        if (json === null) {
          throw new Error("Malformed JSON response",);
        }

        return json;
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
  label: "DeepL",
  readMessage: (body,) => (body as { message?: string }).message,
  clientStatuses: [401, 403, 456,],
},);
