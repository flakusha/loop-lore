// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── HTTP primitives for the Ollama-native provider ────────
//
// Requests the native Ollama API (`/api/chat`, `/api/embed`, `/api/tags`,
// `/api/version`). Auth is optional (Bearer when an apiKey is configured) —
// local Ollama runs typically need none.

import { proxyForUrl, safeFetch, safeJsonStringify, } from "../../../utils";
import type { GenerationMessage, } from "../../gen-types-options";
import { withProviderRetry, } from "../retry";
import type { GenerateRequest, GenerateResponse, } from "../types";
import { ProviderError, } from "../types";
import type { OllamaNativeState, } from "./types";

/**
 * @param role
 */
function mapRole(role: GenerationMessage["role"],): string {
  // Ollama's chat API accepts system/user/assistant/tool. The shared
  // GenerationMessage includes `character` (speaker persona) and `tool`
  // (tool-result turns) — normalize character→assistant for this backend.
  if (role === "character") { return "assistant"; }
  return role;
}

/**
 * @param body
 * @param params
 */
function applyParams(body: Record<string, unknown>, params: GenerateRequest["params"],): void {
  const options: Record<string, unknown> = {};
  if (params.temperature !== undefined) { options.temperature = params.temperature; }
  if (params.maxTokens !== undefined) { options.num_predict = params.maxTokens; }
  if (params.topP !== undefined) { options.top_p = params.topP; }
  if (params.stop !== undefined && params.stop.length > 0) { options.stop = params.stop; }
  if (params.seed !== undefined) { options.seed = params.seed; }
  if (params.topK !== undefined) { options.top_k = params.topK; }
  if (params.minP !== undefined) { options.min_p = params.minP; }
  if (params.repeatPenalty !== undefined) { options.repeat_penalty = params.repeatPenalty; }
  if (params.typicalP !== undefined) { options.typical_p = params.typicalP; }
  if (params.dryMultiplier !== undefined) { options.dry_multiplier = params.dryMultiplier; }
  if (params.dryBase !== undefined) { options.dry_base = params.dryBase; }
  if (params.dryAllowedLength !== undefined) { options.dry_allowed_length = params.dryAllowedLength; }
  if (params.xtcProbability !== undefined) { options.xtc_probability = params.xtcProbability; }
  if (params.dynatempRange !== undefined) { options.dynatemp_range = params.dynatempRange; }
  if (params.dynatempExponent !== undefined) { options.dynatemp_exponent = params.dynatempExponent; }
  if (params.reasoningEffort !== undefined) { body.think = params.reasoningEffort; }
  if (Object.keys(options,).length > 0) { body.options = options; }
}

/**
 * @param state
 * @param req
 * @param stream
 * @returns {Record<string, unknown>}
 */
export function buildBody(
  state: OllamaNativeState,
  req: GenerateRequest,
  stream: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model || state.defaultModel,
    messages: Array.from(req.messages, (m,) => ({
      role: mapRole(m.role,),
      content: m.content ?? "",
      ...(m.name && { name: m.name, }),
      ...(m.tool_call_id && { tool_call_id: m.tool_call_id, }),
      ...(m.tool_calls && m.tool_calls.length > 0 && { tool_calls: m.tool_calls, }),
      ...(m.images && m.images.length > 0 && { images: m.images.map((i,) => i.base64), }),
    }),),
    stream,
  };

  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools;
  }

  applyParams(body, req.params,);
  return body;
}

/**
 * @param signals
 * @returns {AbortSignal | undefined}
 */
export function combineAbortSignals(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const defined: AbortSignal[] = [];
  for (const signal of signals) {
    if (signal) { defined.push(signal,); }
  }

  if (defined.length === 0) { return undefined; }
  const controller = new AbortController();
  for (const signal of defined) {
    if (signal.aborted) {
      controller.abort(signal.reason,);
      return controller.signal;
    }

    signal.addEventListener(
      "abort",
      () => {
        controller.abort(signal.reason,);
      },
      { once: true, },
    );
  }

  return controller.signal;
}

/**
 * Perform a request against the Ollama API with the configured timeout.
 * @param state - Provider state (baseUrl, key, headers)
 * @param url - Full request URL (e.g. `${baseUrl}/api/chat`)
 * @param body - Optional JSON request body
 * @param signal - Caller abort signal
 * @param apiKeyOverride - Per-request key override (BYO support)
 * @returns {Promise<Response>}
 */
export async function fetchRaw(
  state: OllamaNativeState,
  url: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
  apiKeyOverride?: string,
): Promise<Response> {
  const controller = new AbortController();
  const combinedSignal = signal ? combineAbortSignals(signal, controller.signal,) : controller.signal;
  const timeoutId = setTimeout(() => controller.abort(), state.timeout,);
  const effectiveApiKey = apiKeyOverride ?? state.apiKey;

  try {
    const serializedBody = body ? safeJsonStringify(body,) : undefined;
    const result = await safeFetch<Response>(url, {
      method: serializedBody ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(effectiveApiKey && { Authorization: `Bearer ${effectiveApiKey}`, }),
        ...state.headers,
      },
      body: serializedBody?.ok ? serializedBody.value : undefined,
      signal: combinedSignal,
      stream: true,
      includeErrorBody: true,
      handle401: false,
      proxy: proxyForUrl(url,),
    },);

    if (result.ok) { return result.data; }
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

    return new Response(bodyText, { status: result.status, headers: result.headers, },);
  } finally {
    clearTimeout(timeoutId,);
  }
}

/**
 * Fetch with retry for transient failures (network errors + 5xx/429).
 * @param state - Provider state
 * @param path - Request path
 * @param body - Request body
 * @param signal - Abort signal
 * @param apiKey - Per-request key override
 * @returns Parsed JSON body
 */
export async function fetchWithRetry(
  state: OllamaNativeState,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<unknown> {
  const url = `${state.baseUrl}${path}`;
  return await withProviderRetry(
    async () => {
      const response = await fetchRaw(state, url, body, signal, apiKey,);
      if (response.ok) { return await response.json(); }
      return await handleErrorResponse(response,);
    },
    state.retries,
    signal,
  );
}

/**
 * Map a non-2xx response to the appropriate ProviderError subclass.
 * @param response - Failed HTTP response
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<never>}
 */
export async function handleErrorResponse(response: Response,): Promise<never> {
  let message = `Ollama request failed (${response.status})`;
  try {
    const body = (await response.json()) as { error?: string };
    if (body.error) { message = body.error; }
  } catch {
    /* non-JSON body — use status message */
  }

  const status = response.status;
  if (status === 401 || status === 403) {
    throw new ProviderError(message, undefined, status, false,);
  }

  if (status === 429) {
    const retryAfter = Number(response.headers.get("retry-after",) ?? "0",);
    throw new ProviderError(message, undefined, status, true, retryAfter > 0 ? retryAfter : undefined,);
  }

  if (status >= 500) {
    throw new ProviderError(message, undefined, status, true,);
  }

  throw new ProviderError(message, undefined, status, false,);
}

/**
 * Map a done_reason (or a stop-detected stream) to a shared finish value.
 * @param finishReason
 * @param defaultReason
 * @returns {"error" | "cancelled" | "length" | "stop"}
 */
export function mapFinishReason(
  finishReason: string | null | undefined,
  defaultReason: GenerateResponse["finishReason"] = "stop",
): GenerateResponse["finishReason"] {
  switch (finishReason) {
    case "stop": {
      return "stop";
    }

    case "length": {
      return "length";
    }

    case "load":
    case "unload":
    case "error": {
      return "error";
    }

    case null:
    case undefined: {
      return defaultReason;
    }

    default: {
      return "stop";
    }
  }
}
