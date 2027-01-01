// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/transport/negotiation-parsers.ts — Header parsing helpers for negotiation

import { CompressionAlgorithm, TransportProtocol, } from "../db/enums";

/**
 * Read the `q` weight from one header entry (RFC 9110 §12.5.1).
 * Scans every `;`-separated parameter so `q` need not be first; an absent
 * or non-numeric weight defaults to 1.
 */
function parseQuality(part: string,): number {
  const params = part.split(";", 100,);
  for (let i = 1; i < params.length; i++) {
    const [name, value,] = params[i]!.split("=", 2,);
    if (name?.trim().toLowerCase() !== "q" || value === undefined) { continue; }
    const raw = Number(value.trim(),);
    return Number.isFinite(raw,) ? Math.min(1, Math.max(0, raw,),) : 1;
  }

  return 1;
}

/**
 * Parse `Accept` header into ordered protocol preference list.
 * @param accept
 * @returns {TransportProtocol[]}
 */
export function parseAcceptProtocols(accept: string | null,): TransportProtocol[] {
  if (!accept) { return []; }
  const map: Record<string, TransportProtocol> = {
    "http/1.1": TransportProtocol.Http1_1,
    "http/2": TransportProtocol.Http2,
    "http/3": TransportProtocol.Http3,
    websocket: TransportProtocol.WebSocket,
    webtransport: TransportProtocol.WebTransport,
  };

  const parsed: { protocol: TransportProtocol; q: number }[] = [];
  for (const part of accept.split(",", 100,)) {
    const key = part.split(";", 1,)[0]!.trim().toLowerCase();
    const q = parseQuality(part,);
    if (!Object.hasOwn(map, key,)) {
      continue;
    }

    // q<=0 means "not acceptable" (RFC 7231) — exclude from negotiation.
    if (q <= 0) { continue; }
    parsed.push({ protocol: map[key]!, q, },);
  }

  const sorted = parsed.toSorted((a, b,) => b.q - a.q);
  return Array.from(sorted, (entry,) => entry.protocol,);
}

/**
 * Parse `Accept-Encoding` header into ordered compression preference list.
 * @param acceptEncoding
 * @returns {CompressionAlgorithm[]}
 */
export function parseAcceptEncoding(acceptEncoding: string | null,): CompressionAlgorithm[] {
  if (!acceptEncoding) { return []; }
  const map: Record<string, CompressionAlgorithm> = {
    zstd: CompressionAlgorithm.Zstd,
    br: CompressionAlgorithm.Brotli,
    gzip: CompressionAlgorithm.Gzip,
    identity: CompressionAlgorithm.None,
  };

  const parsed: { algorithm: CompressionAlgorithm; q: number }[] = [];

  const mentioned = new Set<string>();

  let wildcardQuality = 0;

  for (const part of acceptEncoding.split(",", 100,)) {
    const key = part.split(";", 1,)[0]!.trim().toLowerCase();
    const q = parseQuality(part,);

    // RFC 9110 §12.5.3: "*" matches any encoding not explicitly listed.
    if (key === "*") {
      wildcardQuality = q;
      continue;
    }

    if (!Object.hasOwn(map, key,)) {
      continue;
    }

    mentioned.add(key,);

    // q<=0 means "not acceptable" (RFC 9110) — exclude from negotiation.
    if (q <= 0) { continue; }
    parsed.push({ algorithm: map[key]!, q, },);
  }

  // Wildcard fills in every compression algorithm the client neither
  // accepted explicitly nor refused (mentioned covers q=0 refusals too).
  if (wildcardQuality > 0) {
    for (const key of ["br", "gzip", "zstd",]) {
      if (!mentioned.has(key,)) { parsed.push({ algorithm: map[key]!, q: wildcardQuality, },); }
    }
  }

  const sorted = parsed.toSorted((a, b,) => b.q - a.q);
  return Array.from(sorted, (entry,) => entry.algorithm,);
}

/**
 * Effective quality for one media type under an `Accept` header (RFC 9110
 * §12.5.1): the q of the MOST SPECIFIC matching range wins
 * (exact > type/* > *\/*); no matching range ⇒ 0. Case-insensitive.
 * @param accept raw Accept header (nullable)
 * @param mediaType target type, e.g. "application/json"
 * @param includeWildcard when false, the full wildcard range never matches (explicit ranges only)
 * @returns {number} quality in [0, 1]
 */
export function mediaRangeQuality(accept: string | null, mediaType: string, includeWildcard = true,): number {
  if (!accept) { return 0; }

  const [type, subtype,] = mediaType.toLowerCase().split("/", 2,);

  let bestSpecificity = -1;

  let bestQuality = 0;

  for (const part of accept.split(",", 100,)) {
    const range = part.split(";", 1,)[0]!.trim().toLowerCase();
    const [rangeType, rangeSubtype,] = range.split("/", 2,);

    let specificity = -1;

    if (rangeType === type && rangeSubtype === subtype) { specificity = 2; }
    else if (rangeType === type && rangeSubtype === "*") { specificity = 1; }
    else if (includeWildcard && rangeType === "*" && rangeSubtype === "*") { specificity = 0; }

    if (specificity > bestSpecificity) {
      bestSpecificity = specificity;
      bestQuality = parseQuality(part,);
    }
  }

  return bestSpecificity < 0 ? 0 : bestQuality;
}

/**
 * Effective quality for any media type with the given subtype under an
 * `Accept` header: only ranges naming the subtype count (`text/markdown`,
 * `*\/markdown`, …); `type/*` and the full wildcard never match, so wildcard-only
 * Accept headers (curl/browser defaults) yield 0. Most specific range
 * wins (named type > `*` type). Case-insensitive.
 * @param accept raw Accept header (nullable)
 * @param subtype target subtype, e.g. "markdown"
 * @returns {number} quality in [0, 1]
 */
export function mediaSubtypeQuality(accept: string | null, subtype: string,): number {
  if (!accept) { return 0; }

  const target = subtype.toLowerCase();

  let bestSpecificity = -1;

  let bestQuality = 0;

  for (const part of accept.split(",", 100,)) {
    const range = part.split(";", 1,)[0]!.trim().toLowerCase();
    const [rangeType, rangeSubtype,] = range.split("/", 2,);

    if (rangeSubtype !== target) { continue; }

    const specificity = rangeType === "*" ? 1 : 2;

    if (specificity > bestSpecificity) {
      bestSpecificity = specificity;
      bestQuality = parseQuality(part,);
    }
  }

  return bestSpecificity < 0 ? 0 : bestQuality;
}

/**
 * Parse `Sec-WebSocket-Extensions` or custom extension header.
 * @param header
 * @returns {string[]}
 */
export function parseExtensions(header: string | null,): string[] {
  if (!header) { return []; }
  return Array.from(header.split(",",), (ext,) => ext.trim().split(";", 1,)[0]!.trim(),);
}
