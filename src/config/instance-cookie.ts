// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/instance-cookie.ts — per-instance auth cookie name. Cookies
// ignore ports (RFC 6265 §5.1.4), so two local instances on one host need
// distinct names or the second login replaces the first session.

import { DEFAULT_INSTANCE_SLUG, resolveInstanceSlug, } from "./state-dir";

/** Unscoped token cookie; used when the instance slug is `default`. */
export const AUTH_COOKIE = "ll_token";

/**
 * Auth cookie name for this process. A named instance gets a suffixed name;
 * the default instance keeps `ll_token` so existing deployments are unchanged.
 * @returns Cookie name
 */
export function authCookieName(): string {
  const slug = resolveInstanceSlug();
  return slug === DEFAULT_INSTANCE_SLUG ? AUTH_COOKIE : `${AUTH_COOKIE}_${slug}`;
}

/**
 * Read one cookie by exact name from a Cookie header.
 * @param header Raw Cookie header, or null
 * @param name Exact cookie name
 * @returns Value, or null when absent
 */
export function readNamedCookie(header: string | null, name: string,): string | null {
  if (header === null) { return null; }
  for (const part of header.split(";",)) {
    const separator = part.indexOf("=",);
    if (separator < 0 || part.slice(0, separator,).trim() !== name) { continue; }
    return part.slice(separator + 1,);
  }

  return null;
}
