// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── HTTP / request-building dispatchers ──────────────────
//
// Extracted from the `OpenAiCompatibleProvider` class body. Each dispatcher is
// Threaded with an explicit `state` handle (the class's private fields).

// size-allow: 375

import { safeFetch, safeJsonStringify, safeResponseJson, } from "../../../utils";
import type { GenerationMessage, } from "../../gen-types-options";
import { harvestRateLimitHeaders, } from "../http-shared";
import { withProviderRetry, } from "../retry";
import type { GenerateRequest, } from "../types";
import { ProviderAuthError, ProviderError, ProviderRateLimitError, } from "../types";
import type { OpenAiCompatibleState, } from "./types";

/**
 * CamelCase param name → snake_case body key (`dryBase` → `dry_base`).
 * Lets the override loop in `buildBody` recognise already-mapped params
 * without a separately maintained key list (which rots on every new param).
 * @param key CamelCase param name from `GenerateRequest.params`.
 */
function toSnakeCase(key: string,): string {
  return key.replace(/([A-Z])/g, (ch,) => `_${ch.toLowerCase()}`,);
}

/**
 * Copy OpenAI-standard sampling params into the request body.
 * @param body
 * @param params
 */
function applyCommonParams(body: Record<string, unknown>, params: GenerateRequest["params"],): void {
  if (params.temperature !== undefined) { body.temperature = params.temperature; }
  if (params.maxTokens !== undefined) { body.max_tokens = params.maxTokens; }
  if (params.topP !== undefined) { body.top_p = params.topP; }
  if (params.stop !== undefined) { body.stop = params.stop; }
  if (params.presencePenalty !== undefined) { body.presence_penalty = params.presencePenalty; }
  if (params.frequencyPenalty !== undefined) { body.frequency_penalty = params.frequencyPenalty; }
}

/**
 * Copy llama.cpp extended sampling params into the request body.
 * @param body
 * @param params
 */
function applyLlamaParams(body: Record<string, unknown>, params: GenerateRequest["params"],): void {
  if (params.minP !== undefined) { body.min_p = params.minP; }
  if (params.topK !== undefined) { body.top_k = params.topK; }
  if (params.typicalP !== undefined) { body.typical_p = params.typicalP; }
  if (params.repeatPenalty !== undefined) { body.repeat_penalty = params.repeatPenalty; }
  if (params.dryMultiplier !== undefined) { body.dry_multiplier = params.dryMultiplier; }
  if (params.dryBase !== undefined) { body.dry_base = params.dryBase; }
  if (params.dryAllowedLength !== undefined) { body.dry_allowed_length = params.dryAllowedLength; }
  if (params.xtcProbability !== undefined) { body.xtc_probability = params.xtcProbability; }
  if (params.dynatempRange !== undefined) { body.dynatemp_range = params.dynatempRange; }
  if (params.dynatempExponent !== undefined) { body.dynatemp_exponent = params.dynatempExponent; }
  if (params.reasoningBudget !== undefined) { body.reasoning_budget = params.reasoningBudget; }
  if (params.reasoningEffort !== undefined) { body.reasoning_effort = params.reasoningEffort; }
  if (params.chatTemplateKwargs !== undefined) { body.chat_template_kwargs = params.chatTemplateKwargs; }
  if (params.reasoningFormat !== undefined) { body.reasoning_format = params.reasoningFormat; }
  if (params.cachePrompt !== undefined) { body.cache_prompt = params.cachePrompt; }
  if (params.grammar !== undefined) { body.grammar = params.grammar; }
  if (params.responseFormat !== undefined) { body.response_format = params.responseFormat; }
}

/**
 * OpenAI vision contract: an image-bearing message serializes as content parts
 * (text + `image_url` data URLs). The internal `images` field is stripped — it
 * is not part of the wire format. Text-only messages pass through untouched.
 * @param msg
 */
function withoutInternalFields(msg: GenerationMessage,): GenerationMessage {
  if (msg.cacheBand === undefined && msg.id === undefined) { return msg; }
  const clean = { ...msg, };
  delete clean.cacheBand;
  delete clean.id;
  return clean;
}

function toOpenAiMessage(msg: GenerationMessage,): GenerationMessage | Record<string, unknown> {
  const clean = withoutInternalFields(msg,);
  if (!clean.images || clean.images.length === 0) { return clean; }

  const { images, ...rest } = clean;
  return {
    ...rest,
    content: [
      { type: "text", text: clean.content, },
      ...Array.from(images, (img,) => ({
        type: "image_url",
        image_url: { url: `data:${img.mediaType};base64,${img.base64}`, },
      }),),
    ],
  };
}

/**
 * @param state
 * @param req
 * @param stream
 * @returns {Record<string, unknown>}
 */
export function buildBody(
  state: OpenAiCompatibleState,
  req: GenerateRequest,
  stream: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model || state.defaultModel,
    messages: Array.from(req.messages, toOpenAiMessage,),
    stream,
  };

  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools;
  }

  applyCommonParams(body, req.params,);
  applyLlamaParams(body, req.params,);

  // Provider-specific overrides — anything not already mapped above passes
  // Through verbatim. The snake_case check catches camelCase params whose
  // mapped key is already in the body, so no key list to keep in sync.
  // `Undefined` values are skipped: the route layer always sets every known
  // key, and forwarding them would leak camelCase names as own properties.
  for (const [key, value,] of Object.entries(req.params,)) {
    // Skip unset values (route layer sets every known key) and prototype-pollution
    // keys (`__proto__` setter, `constructor`/`prototype` shadowing).
    if (value === undefined || key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }

    if (Object.hasOwn(body, key,) || Object.hasOwn(body, toSnakeCase(key,),)) {
      continue;
    }

    body[key] = value;
  }

  return body;
}

/**
 * @param signals
 * @returns {AbortSignal}
 */
export function combineAbortSignals(...signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const signal of signals) {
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
 * @param state
 * @param url
 * @param body
 * @param signal
 * @param apiKeyOverride
 * @returns {Promise<Response>}
 */
export async function fetchRaw(
  state: OpenAiCompatibleState,
  url: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
  apiKeyOverride?: string,
): Promise<Response> {
  const controller = new AbortController();
  const combinedSignal = signal ? combineAbortSignals(signal, controller.signal,) : controller.signal;

  const timeoutId = setTimeout(() => {
    controller.abort();
  }, state.timeout,);

  const effectiveApiKey = apiKeyOverride ?? state.apiKey;
  // The deadline stays armed until the response BODY is fully consumed: a
  // stalled upstream (headers sent, then no bytes) must not hang a
  // generation attempt forever. Only when we return an error Response (its
  // body is already buffered) does the timer release here.
  let armed = true;

  /**
   * @param body - the upstream body stream to guard
   * @returns a stream that races each read against the deadline, aborting
   *   the upstream on stall and releasing the timer once the body is done,
   *   errored, or cancelled
   */
  function guardBody(body: ReadableStream<Uint8Array>,): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    return new ReadableStream<Uint8Array>({
      async pull(out,) {
        let readTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          const deadline = new Promise<never>((_resolve, reject,) => {
            readTimer = setTimeout(() => {
              // Abort the fetch controller so a real fetch tears down the socket.
              controller.abort();
              reject(new DOMException("Aborted", "AbortError",),);
            }, state.timeout,);
          },);

          const result = await Promise.race([reader.read(), deadline,],);
          clearTimeout(readTimer,);
          if (result.done) {
            armed = false;
            clearTimeout(timeoutId,);
            out.close();
            return;
          }

          out.enqueue(result.value,);
        } catch (error) {
          clearTimeout(readTimer,);
          armed = false;
          clearTimeout(timeoutId,);
          out.error(error,);
        }
      },
      cancel() {
        armed = false;
        clearTimeout(timeoutId,);
        void reader.cancel();
      },
    },);
  }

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
    },);

    if (result.ok) {
      const data = result.data;
      harvestRateLimitHeaders(state.name, data.headers,);
      if (!data.body) {
        armed = false;
        clearTimeout(timeoutId,);
        return data;
      }

      return new Response(guardBody(data.body,), {
        status: data.status,
        statusText: data.statusText,
        headers: data.headers,
      },);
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

    armed = false;
    clearTimeout(timeoutId,);
    harvestRateLimitHeaders(state.name, result.headers,);
    return new Response(bodyText, { status: result.status, headers: result.headers, },);
  } finally {
    if (armed) { clearTimeout(timeoutId,); }
  }
}

/**
 * @param state
 * @param path
 * @param body
 * @param signal
 * @param apiKey
 * @returns {Promise<unknown>}
 */
export async function fetchWithRetry(
  state: OpenAiCompatibleState,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<unknown> {
  const url = `${state.baseUrl}${path}`;

  return await withProviderRetry(
    async () => {
      const response = await fetchRaw(state, url, body, signal, apiKey,);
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
 * @param response
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<never>}
 */
export async function handleErrorResponse(response: Response,): Promise<never> {
  let errorBody: { error?: { message?: string; code?: string } } | undefined;
  try {
    const parsed = await safeResponseJson(response,);
    if (parsed !== null) {
      errorBody = parsed as { error?: { message?: string; code?: string } };
    }
  } catch {
    // Unable to parse error body
  }

  const message = errorBody?.error?.message ?? response.statusText;

  switch (response.status) {
    case 401: {
      throw new ProviderAuthError(message,);
    }

    case 429: {
      const retryAfter = response.headers.get("retry-after",);
      throw new ProviderRateLimitError(retryAfter ? Number(retryAfter,) : undefined,);
    }

    case 400: {
      throw new ProviderError(message, undefined, 400, false,);
    }

    case 422: {
      throw new ProviderError(message, undefined, 422, false,);
    }

    case 409: {
      // Residency/slot conflicts (e.g. Lemonade slots_pinned_error,
      // router_residency_conflict) are transient: another model is loading
      // or pinned. Retry/backoff (and failover) may succeed once it settles.
      throw new ProviderError(message, undefined, 409, true,);
    }

    case 501: {
      // Unsupported capability (e.g. decision model without an image
      // projector, non-decision GGUF) — permanent for this provider+model,
      // never worth a retry. Failover across providers stays in
      // callWithFailover, which sees a terminal error, not a backoff.
      throw new ProviderError(message, undefined, 501, false,);
    }

    case 500:
    case 502:
    case 503: {
      throw new ProviderError(message, undefined, response.status, true,);
    }

    default: {
      throw new ProviderError(message, undefined, response.status, response.status >= 500,);
    }
  }
}

/**
 * @param reason
 * @returns {"error" | "cancelled" | "length" | "stop"}
 */
export function mapFinishReason(
  reason: string | null | undefined,
): "stop" | "length" | "error" | "cancelled" {
  if (!reason || reason === "null") { return "stop"; }
  if (reason === "stop") { return "stop"; }
  if (reason === "length") { return "length"; }
  return "error";
}
