// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Safe fetch public types.
 */

/** Result of a safe fetch operation */
export type FetchResult<T,> =
  | { ok: true; data: T; status: number; headers: Headers }
  | { ok: false; error: Error; status?: number; headers?: Headers };

/**
 * A failed request's error: the transport message, plus the HTTP status and
 * — when the caller asked for it — the body the server answered with.
 *
 * `body` is the parsed JSON when the response's content type said JSON, and
 * the raw text otherwise. It is what lets a caller show the server's own
 * reason instead of a bare status line.
 */
export interface FetchFailure extends Error {
  /** The HTTP status, when the server answered. */
  status?: number;
  /** The failed response's body — parsed JSON or raw text. */
  body?: unknown;
}

/**
 * Authentication/CSRF configuration for safeFetch.
 *
 * Browser (cookie-only): pass `csrfToken` from `document.cookie`; auth rides
 * the HttpOnly `ll_token` cookie automatically. Never pass a token from
 * `localStorage` — no writer exists and anything stored there is XSS-stealable.
 * Non-browser (TUI/server): pass `sessionToken`/`apiKey`/`authorization`,
 * which inject an `Authorization: Bearer` header the server also accepts
 * (`src/middleware/auth/authenticate.ts` tries Bearer before the cookie).
 *
 * This replaces the browser-specific logic in `feFetch` with a
 * universal interface that works in both environments.
 */
export interface FetchAuth {
  /** CSRF token (browser) — injected as X-CSRF-Token header */
  csrfToken?: string;
  /** Bearer token (TUI/server only, never browser localStorage) — injected as Authorization: Bearer header */
  sessionToken?: string;
  /** API key (server) — injected as Authorization: Bearer header */
  apiKey?: string;
  /** Custom authorization header value (overrides sessionToken/apiKey) */
  authorization?: string;
  /** Additional headers to merge */
  extraHeaders?: Record<string, string>;
}

/** Options for safeFetch */
export interface SafeFetchOptions extends Omit<RequestInit, "body" | "signal" | "redirect"> {
  /** Request body — will be safely JSON-stringified */
  body?: unknown;
  /**
   * Redirect policy. Defaults to "manual": a fetch of an untrusted URL must
   * not be able to redirect the request to another host (SSRF amplification),
   * so "manual" hands the 3xx response back to the caller without following
   * it. Callers that trust the endpoint opt in to "follow" explicitly;
   * "error" fails the request when the server answers with a redirect.
   */
  redirect?: "follow" | "manual" | "error";
  /** Timeout in milliseconds (default: 30_000) */
  timeout?: number;
  /** Maximum response body size in bytes (default: 10_485_760 = 10MB) */
  maxSize?: number;
  /** Optional AbortSignal for external cancellation */
  signal?: AbortSignal;
  /** If true, response body is parsed as JSON; if false, returned as text */
  parseJson?: boolean;
  /**
   * If true, a failed response's body is captured and attached to the
   * returned error as `body` — parsed JSON when the content type said JSON,
   * otherwise the raw text. Opt-in: reading the body of a failed response
   * costs memory, and only a caller that shows the server's own reason needs
   * it.
   */
  includeErrorBody?: boolean;
  /**
   * If true, the raw `Response` is returned as-is (`data` carries the live
   * `Response`, body unconsumed) and no timeout is armed. For streaming
   * responses (SSE, downloads) where buffering `response.text()` would defeat
   * incremental reads and abort long-lived streams. 401/non-2xx handling is
   * unchanged.
   */
  stream?: boolean;
  /**
   * Override the fetch implementation (test seam).
   * Defaults to the global fetch. Stripped before RequestInit is built.
   */
  fetchImpl?: typeof fetch;
  /**
   * Bun-only proxy override, passed through to the underlying fetch via the
   * RequestInit spread (browsers ignore the unknown key). Pass
   * proxyForUrl(url) so loopback legs bypass proxy env while remote legs
   * keep the default. Never set for remote providers.
   */
  proxy?: string | false;
  /** Authentication/CSRF configuration (replaces feFetch's browser-only logic) */
  auth?: FetchAuth;
  /**
   * If true (default), a 401 response triggers the onAuthError callback.
   * Set to false to handle 401s manually.
   */
  handle401?: boolean;
  /** Callback for 401 responses — redirect to login, etc. */
  onAuthError?: () => void;
  /**
   * TLS overrides for server runtimes (Bun/Node). Passed through to the
   * underlying fetch; never set from browser code.
   */
  tls?: {
    /** PEM CA bundle(s) to trust for this request (overrides system store). */
    ca?: string[];
  };
}
