// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * URL Validation — SSRF protection for provider endpoints.
 *
 * Validates URLs used for LLM/image generation providers to prevent
 * Server-Side Request Forgery (SSRF). By default allows local/private
 * IPs and localhost (the common local inference pattern). Remote URLs
 * require explicit allowlist entries.
 */
import { lookup, } from "node:dns/promises";
import { isIP, } from "node:net";

import { isLocalIPv4, isLocalIPv6, isMetadataTarget, } from "./url-validation-ip.ts";

export { isMetadataTarget, };

/** */
export interface UrlValidationOptions {
  /** Allowed hostnames/IPs beyond local ranges (e.g. "api.openai.com") */
  allowlist?: string[];
  /** Block local/private IPs (override default allow). Default: false (local IPs allowed). */
  blockLocalAddrs?: boolean;
  /** Allowed schemes. Default: ["http", "https"] */
  allowedSchemes?: string[];
}

/** */
export interface UrlValidationResult {
  ok: boolean;
  /** Sanitized URL string (original if ok) */
  url: string;
  /** Error message if not ok */
  error?: string;
  /** Is this a local/private address? (informational) */
  local?: boolean;
}

/**
 * Validate a provider URL against SSRF rules.
 *
 * Default: allows local/private IPs + localhost, blocks remote unless in allowlist.
 * Set `blockLocalAddrs: true` to restrict to allowlist only.
 * @param urlString - raw URL from config
 * @param options - validation rules
 * @returns result with ok flag and sanitized URL
 */
export function validateProviderUrl(
  urlString: string,
  options: UrlValidationOptions = {},
): UrlValidationResult {
  const allowedSchemes = options.allowedSchemes ?? ["http", "https",];
  const allowlist = options.allowlist ?? [];
  const blockLocal = options.blockLocalAddrs ?? false;

  let parsed: URL;
  try {
    parsed = new URL(urlString,);
  } catch {
    return { ok: false, url: urlString, error: "Invalid URL: could not parse", };
  }

  if (!allowedSchemes.includes(parsed.protocol.replace(":", "",),)) {
    return {
      ok: false,
      url: urlString,
      error: `Scheme "${parsed.protocol}" not allowed. Must be one of: ${allowedSchemes.join(", ",)}`,
    };
  }

  const hostname = parsed.hostname;

  // Check allowlist first (exact match or wildcard suffix "*.example.com")
  for (const allowed of allowlist) {
    if (hostname === allowed) {
      return { ok: true, url: urlString, local: false, };
    }

    if (allowed.startsWith("*.",) && hostname.endsWith(allowed.slice(1,),)) {
      return { ok: true, url: urlString, local: false, };
    }
  }

  // Cloud-metadata endpoints are never a legitimate provider target.
  if (isMetadataTarget(hostname,)) {
    return {
      ok: false,
      url: urlString,
      error: `Metadata endpoint ${hostname} is not allowed`,
      local: true,
    };
  }

  // Check if it's an IP address
  const ipVersion = isIP(hostname,);
  if (ipVersion) {
    const isLocal = isLocalIPv4(hostname,) || hostname === "::1" || isLocalIPv6(hostname,);

    if (isLocal) {
      if (blockLocal) {
        return {
          ok: false,
          url: urlString,
          error: `Local IP ${hostname} blocked by blockLocalAddrs option`,
          local: true,
        };
      }

      return { ok: true, url: urlString, local: true, };
    }

    // Remote IP not in allowlist
    return {
      ok: false,
      url: urlString,
      error: `Remote IP ${hostname} not in allowlist. Add to allowlist or use local address.`,
      local: false,
    };
  }

  // Hostname (not IP) — check against localhost
  if (hostname === "localhost" || hostname.endsWith(".local",)) {
    if (blockLocal) {
      return {
        ok: false,
        url: urlString,
        error: `Local hostname "${hostname}" blocked by blockLocalAddrs option`,
        local: true,
      };
    }

    return { ok: true, url: urlString, local: true, };
  }

  // Remote hostname not in allowlist
  return {
    ok: false,
    url: urlString,
    error: `Remote host "${hostname}" not in allowlist. Add to allowlist for remote providers.`,
    local: false,
  };
}

/**
 * Validate multiple provider URLs at once.
 * @param entries - array of { name, url } pairs to validate
 * @param options - shared validation options
 * @returns map of name → result
 */
export function validateProviderUrls(
  entries: { name: string; url: string }[],
  options: UrlValidationOptions = {},
): Record<string, UrlValidationResult> {
  const results: Record<string, UrlValidationResult> = {};
  for (const { name, url, } of entries) {
    results[name] = validateProviderUrl(url, options,);
  }

  return results;
}

/**
 * Resolve a hostname to every address it maps to (A + AAAA).
 * Injected in tests so no network access is required.
 */
export type HostResolver = (hostname: string,) => Promise<string[]>;

/**
 * Default budget for a DNS resolution during validation, in ms.
 * Matches the repo's other peer/probe network budgets (`PEER_FETCH_TIMEOUT_MS`,
 * the 5s probe timeout behind `probePeerHealth`).
 */
export const DNS_TIMEOUT_MS = 5_000;

/** */
export interface FetchUrlOptions {
  /** DNS resolver seam. Defaults to node:dns `lookup` with `all: true`. */
  resolve?: HostResolver;
  /** Budget for one resolution attempt in ms. Defaults to {@link DNS_TIMEOUT_MS}. */
  dnsTimeoutMs?: number;
}

const defaultResolve: HostResolver = async (hostname: string,) => {
  const records = await lookup(hostname, { all: true, verbatim: true, },);
  return records.map((r,) => r.address);
};

/**
 * Validate a user-supplied URL before the server fetches it.
 *
 * This is the inverse of {@link validateProviderUrl}: local and private
 * addresses are BLOCKED and public ones allowed. The hostname's DNS records are
 * resolved first, so a public hostname pointing at a private address cannot
 * smuggle a request past a string test on the hostname. Failures fail closed.
 * @param urlString - raw URL from the request
 * @param options - resolver seam
 * @returns result with ok flag; on failure `error` explains why
 */
export async function validateFetchUrl(
  urlString: string,
  options: FetchUrlOptions = {},
): Promise<UrlValidationResult> {
  let parsed: URL;
  try {
    parsed = new URL(urlString,);
  } catch {
    return { ok: false, url: urlString, error: "Invalid URL", };
  }

  const scheme = parsed.protocol.replace(":", "",);
  if (scheme !== "http" && scheme !== "https") {
    return { ok: false, url: urlString, error: `Scheme ${scheme} not allowed`, };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "",);
  const reject = (error: string, local: boolean,): UrlValidationResult => ({
    ok: false,
    url: urlString,
    error,
    local,
  });

  // A literal address needs no resolution. Metadata endpoints that look
  // public (100.100.100.200) are blocked by name, not by range.
  if (isIP(hostname,)) {
    return isLocalIPv4(hostname,) || isLocalIPv6(hostname,) || isMetadataTarget(hostname,)
      ? reject(`Address ${hostname} is private or restricted`, true,)
      : { ok: true, url: urlString, local: false, };
  }

  // Known metadata hostnames are refused before they are trusted to resolve.
  if (isMetadataTarget(hostname,)) {
    return reject(`Host ${hostname} is a metadata endpoint`, false,);
  }

  const resolve = options.resolve ?? defaultResolve;
  const dnsTimeoutMs = options.dnsTimeoutMs ?? DNS_TIMEOUT_MS;
  let addresses: string[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A hung resolver must not stall the caller unboundedly: race it against a
    // timer. The timeout surfaces through the same "Could not resolve host"
    // failure as any other resolution error — no new error class.
    addresses = await Promise.race([
      resolve(hostname,),
      new Promise<never>((_, reject,) => {
        timer = setTimeout(() => reject(new Error(`DNS lookup timed out after ${dnsTimeoutMs}ms`,),), dnsTimeoutMs,);
      },),
    ],);
  } catch (error: unknown) {
    const why = error instanceof Error ? error.message : String(error,);
    return reject(`Could not resolve host: ${why}`, false,);
  } finally {
    clearTimeout(timer,);
  }

  if (addresses.length === 0) { return reject("Host resolved to no addresses", false,); }

  for (const address of addresses) {
    const bare = address.replace(/^\[|\]$/g, "",);
    if (isIP(bare,) && (isLocalIPv4(bare,) || isLocalIPv6(bare,) || isMetadataTarget(bare,))) {
      return reject(`Host resolves to the private address ${bare}`, true,);
    }
  }

  return { ok: true, url: urlString, local: false, };
}
