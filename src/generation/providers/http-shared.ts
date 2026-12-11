// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared plumbing for the text-provider HTTP clients (anthropic, deepl,
 * google-translate, libretranslate, ollama-native). Each provider keeps its
 * own auth headers, error-body shape and quota statuses; only the transport
 * skeleton is shared here. `openai-compatible/http.ts` still carries its own
 * copies (sibling-owned file) and is not migrated.
 */

import { safeResponseJson, } from "../../utils";
import { ProviderError, } from "./types";

/** Pull the human-readable failure message out of one provider error body. */
type ProviderErrorMessageReader = (body: unknown,) => string | undefined;

/** Options for {@link makeHandleErrorResponse}. */
interface HandleErrorResponseOpts {
  /** Provider name used in the fallback request-failed message. */
  label: string;
  /** Reads the provider error message from the parsed JSON body. */
  readMessage: ProviderErrorMessageReader;
  /** Statuses that map to a non-retryable ProviderError; defaults to auth failures. */
  clientStatuses?: readonly number[];
}

/**
 * Build a provider `handleErrorResponse`: maps a non-2xx response to the
 * appropriate ProviderError subclass (non-retryable client statuses,
 * retry-after-carrying 429, retryable 5xx).
 * @param opts - The provider label, error-body reader and client statuses
 * @returns the provider error mapper
 */
export function makeHandleErrorResponse(opts: HandleErrorResponseOpts,) {
  const { label, readMessage, clientStatuses = [401, 403,], } = opts;
  /**
   * Map a non-2xx response to the appropriate ProviderError subclass.
   * @param response - Failed HTTP response
   * @throws {ProviderError} Always — this is the throw path
   * @returns {Promise<never>}
   */
  const handleErrorResponse = async (response: Response,): Promise<never> => {
    let message = `${label} request failed (${response.status})`;
    try {
      const read = readMessage(await safeResponseJson(response,),);
      if (read) { message = read; }
    } catch {
      /* non-JSON body — use status message */
    }

    const status = response.status;
    if (clientStatuses.includes(status,)) {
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
  };

  return handleErrorResponse;
}

/**
 * Combine several (possibly undefined) abort signals into one: the combined
 * signal aborts as soon as any input aborts, carrying that signal reason.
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
