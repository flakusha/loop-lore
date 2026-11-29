// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared plumbing for the text-provider HTTP clients (anthropic, deepl,
 * google-translate, libretranslate, ollama-native). Each provider keeps its
 * own auth headers, error-body shape and quota statuses; only the transport
 * skeleton is shared here. `openai-compatible/http.ts` still carries its own
 * copies (sibling-owned file) and is not migrated.
 */

import { ProviderError, } from "./types";

/** Pull the human-readable failure message out of one provider error body. */
export type ProviderErrorMessageReader = (body: unknown,) => string | undefined;

/** */
export interface HandleErrorResponseOpts {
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
 * @param root0
 * @param root0.label
 * @param root0.readMessage
 * @param root0.clientStatuses
 * @returns the provider error mapper
 */
export function makeHandleErrorResponse(
  { label, readMessage, clientStatuses = [401, 403,], }: HandleErrorResponseOpts,
) {
  /**
   * Map a non-2xx response to the appropriate ProviderError subclass.
   * @param response - Failed HTTP response
   * @throws {ProviderError} Always — this is the throw path
   * @returns {Promise<never>}
   */
  return async (response: Response,): Promise<never> => {
    let message = `${label} request failed (${response.status})`;
    try {
      message = readMessage(await response.json(),) ?? message;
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
