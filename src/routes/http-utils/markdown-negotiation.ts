// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/http-utils/markdown-negotiation.ts — Accept-driven markdown
// representation selection for read APIs (PLAN-markdown-negotiation-p4p5).

import { mediaRangeQuality, mediaSubtypeQuality, } from "../../transport/negotiation-parsers";

/**
 * Whether the requester explicitly asked for a markdown representation.
 * An explicit `?format=` param beats `Accept`; otherwise an explicit
 * markdown media range (`text/markdown`, `application/markdown`, or
 * `*\/markdown`) with q>0 that does not lose to JSON wins (tie ⇒ markdown,
 * the requester named it). The full wildcard / `text/*` alone never trigger markdown, so
 * browser/curl defaults keep today's JSON.
 * @param request
 * @param explicitFormat raw `format` query value, when the route has one
 * @returns {boolean}
 */
export function wantsMarkdown(request: Request, explicitFormat?: string | null,): boolean {
  if (explicitFormat !== undefined && explicitFormat !== null && explicitFormat !== "") {
    const format = explicitFormat.toLowerCase();

    return format === "markdown" || format === "md";
  }

  const accept = request.headers.get("Accept",);

  const markdownQuality = mediaSubtypeQuality(accept, "markdown",);

  if (markdownQuality <= 0) { return false; }

  return markdownQuality >= mediaRangeQuality(accept, "application/json",);
}

/**
 * Whether the requester explicitly selected JSON over markdown: an
 * explicit `application/json` (or `application/*`) range with q greater
 * than any markdown range. The full wildcard alone never counts, so
 * curl/browser defaults keep a markdown-default export in markdown.
 * @param request
 * @returns {boolean}
 */
export function wantsJson(request: Request,): boolean {
  const accept = request.headers.get("Accept",);

  const jsonQuality = mediaRangeQuality(accept, "application/json", false,);

  return jsonQuality > 0 && jsonQuality > mediaSubtypeQuality(accept, "markdown",);
}

/**
 * Whether the requester explicitly asked for an HTML representation.
 * Explicit `?format=html` wins; otherwise an explicit `text/html` range
 * (full wildcard excluded) with q strictly greater than any markdown
 * range wins, so a joint text/html+text/markdown Accept stays markdown.
 * @param request
 * @param explicitFormat raw `format` query value, when the route has one
 * @returns {boolean}
 */
export function wantsHtml(request: Request, explicitFormat?: string | null,): boolean {
  if (explicitFormat !== undefined && explicitFormat !== null && explicitFormat !== "") {
    return explicitFormat.toLowerCase() === "html";
  }

  const accept = request.headers.get("Accept",);
  const htmlQuality = mediaRangeQuality(accept, "text/html", false,);

  return htmlQuality > 0 && htmlQuality > mediaSubtypeQuality(accept, "markdown",);
}

/**
 * Markdown representation response (RFC 7763): `text/markdown` body with
 * `Vary: Accept` so caches key on the negotiated representation.
 * @param body markdown source
 * @param opts.filename when set, sent as an attachment download
 * @returns {Response}
 */
export function markdownResponse(body: string, opts?: { filename?: string },): Response {
  const headers: Record<string, string> = {
    "Content-Type": "text/markdown; charset=utf-8",
    Vary: "Accept",
  };

  if (opts?.filename) {
    headers["Content-Disposition"] = `attachment; filename="${opts.filename.replaceAll('"', "",)}"`;
  }

  return new Response(body, { headers, },);
}

/**
 * HTML representation response: `text/html` body with `Vary: Accept`.
 * Callers must pass already-escaped/sanitized markup (e.g. the export
 * formatHtml) — this helper performs no sanitization of its own.
 * @param body HTML source
 * @param opts.filename when set, sent as an attachment download
 * @returns {Response}
 */
export function htmlResponse(body: string, opts?: { filename?: string },): Response {
  const headers: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    Vary: "Accept",
  };

  if (opts?.filename) {
    headers["Content-Disposition"] = 'attachment; filename="' + opts.filename.replaceAll(/"/g, "",) + '"';
  }

  return new Response(body, { headers, },);
}
