// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// escapeHtml: the canonical server-side helper (`Bun.escapeHTML` since the
// Bun.escapeHTML adoption), imported from ../views/escape-html and re-exported
// below — strictly stricter than this module's old four-character copy, one
// escape table instead of a duplicate.
import { authCookieName, readNamedCookie, } from "../../config/instance-cookie";
import type { TranslatorFn, } from "../../i18n/types";
import { mediaRangeQuality, } from "../../transport/negotiation-parsers";
import { type HttpStatusCode, jsonError, } from "../http-utils";
import { escapeHtml, } from "../views/escape-html";

/**
 * @param msg
 * @returns a 200 HTML page holding the inline error swap fragment
 */
function errorHtml(msg: string,): Response {
  return new Response(`<p class="error-msg">${escapeHtml(msg,)}</p>`, {
    headers: { "Content-Type": "text/html; charset=utf-8", },
  },);
}

/**
 * Decide whether the caller wants a JSON envelope instead of the legacy
 * HTML error page.
 * htmx form posts set `HX-Request: true` and accept `text/html`. They
 * must keep getting the inline `<p class="error-msg">` swap so the UI
 * doesn't break. JSON API clients explicitly request `application/json`
 * via `Accept` and get a 4xx JSON envelope.
 * BUG-auth-login-silent-fail / BUG-auth-register-silent-fail: this is
 * the content-negotiating answer to the silent-200 HTML bug.
 * @param request
 * @returns true when the caller should get a JSON envelope rather than HTML
 */
function wantsJson(request: Request,): boolean {
  if (request.headers.get("HX-Request",) === "true") { return false; }
  const accept = request.headers.get("Accept",);

  const jsonQuality = mediaRangeQuality(accept, "application/json",);

  // JSON only on an explicit, acceptable JSON range that does not lose to
  // HTML. `*/*` alone ties both at the same q and keeps the legacy HTML
  // error page (curl/browser defaults); `application/json;q=0` is a refusal.
  if (jsonQuality <= 0) { return false; }

  return jsonQuality > mediaRangeQuality(accept, "text/html",);
}

/**
 * JSON error response for API clients. Delegates to the shared `jsonError`
 * envelope so every status resolves through the one code table in
 * `routes/http-utils` (including 5xx, which the old local copy lacked).
 * @param status
 * @param message
 * @param t
 * @returns the JSON error envelope with the requested status
 */
function errorJson(status: HttpStatusCode, message: string, t?: TranslatorFn,): Response {
  try {
    return jsonError({ message, status, t, },);
  } catch {
    // Payload is provably JSON-safe (plain strings); serialization failure is
    // unreachable in practice, so fall back to a static minimal body.
    return new Response('{"error":"serialization failed"}', {
      status,
      headers: { "Content-Type": "application/json", },
    },);
  }
}

/**
 * Content-negotiating error response. htmx form posts (`HX-Request: true`)
 * get the legacy 200+HTML envelope so the inline `<p class="error-msg">`
 * swap keeps working. JSON API clients get a real 4xx JSON envelope.
 * Use this from `handleLogin` / `handleRegister` for every error path
 * that was previously `errorHtml(msg)`.
 * @param request
 * @param status
 * @param message
 * @param t
 * @param fallback
 * @returns the negotiated error response, JSON for API clients and inline HTML otherwise
 */
function errorResponse(
  request: Request,
  status: HttpStatusCode,
  message: string,
  t?: TranslatorFn,
  fallback?: string,
): Response {
  if (wantsJson(request,)) {
    return errorJson(status, message, t,);
  }

  // htmx / legacy HTML path: 200 + inline error message so the existing
  // UI swap contract is preserved. Use `errorJson` directly when you
  // need a non-200 HTML response (e.g. for the 429 rate-limit path).
  // Resolve via translator first; fall back to caller-supplied English when
  // the key is missing. The fallback is what the existing routes used to
  // inline at every call site.
  const resolved = t ? t(message,) : (fallback ?? message);
  return errorHtml(resolved,);
}
// SECURITY NOTE: intentionally NO unverified-JWT extractors here. Previous
// versions exposed extractSessionIdFromJwt/extractUserIdFromJwt which decoded
// the JWT payload without checking the signature. Those helpers were used by
// /me and logout and allowed impersonation / logout-DoS attacks when an
// attacker could set a forged cookie. Always go through verifyJwt().

/**
 * @param request
 * @returns the `ll_token` cookie value, or null when absent
 */
function getTokenFromCookie(request: Request,): string | null {
  return readNamedCookie(request.headers.get("Cookie",), authCookieName(),);
}

export {
  errorHtml,
  errorJson,
  errorResponse,
  escapeHtml,
  getTokenFromCookie,
  wantsJson,
};
