// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure MediaMTX WHIP/WHEP URL helpers (P0-iv design, Phase-1 publish path).
 *
 * Fail-closed like `parseRemoteMediaConfig`: bases carrying credentials, a
 * query string, or a fragment are rejected (the stream key must stay the only
 * path suffix, and secrets never ride in a caller-built base URL), as are
 * non-http(s) or whitespace-bearing bases and out-of-charset stream keys.
 * Builders return `null` on rejection instead of throwing so callers can gate
 * on config presence without try/catch.
 */

const STREAM_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** MediaMTX stream keys: `[A-Za-z0-9_-]{1,64}` — nothing path-like escapes. */
export function isValidStreamKey(key: string,): boolean {
  return typeof key === "string" && STREAM_KEY_RE.test(key,);
}

/**
 * Validate a WHIP/WHEP base and return it with trailing slashes stripped, or
 * `null` when the base is unusable. Path prefixes (`https://host/whip`) are
 * preserved; credentials/query/fragment are not.
 */
function normalizeMediamtxBase(base: string,): string | null {
  if (typeof base !== "string" || base.length === 0 || /\s/.test(base,)) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(base,);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }

  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return null;
  }

  return base.replace(/\/+$/, "",);
}

function buildStreamUrl(base: string, streamKey: string,): string | null {
  if (!isValidStreamKey(streamKey,)) {
    return null;
  }

  const normalized = normalizeMediamtxBase(base,);
  return normalized === null ? null : `${normalized}/${streamKey}`;
}

/** WHIP publish URL: `{whipBase}/{streamKey}` with a single-slash join. */
export function buildWhipUrl(base: string, streamKey: string,): string | null {
  return buildStreamUrl(base, streamKey,);
}

/** WHEP playback URL: `{whepBase}/{streamKey}` with a single-slash join. */
export function buildWhepUrl(base: string, streamKey: string,): string | null {
  return buildStreamUrl(base, streamKey,);
}
