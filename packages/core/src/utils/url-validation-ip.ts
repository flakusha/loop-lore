// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** IP classification helpers for URL validation (SSRF protection). */
import { isIP, } from "node:net";
import { parseIntOr, } from "./parse-number";

/** Link-local IPv4 range (169.254.0.0/16) — cloud metadata endpoints live here. */
const LINK_LOCAL_IPV4: { network: number; mask: number } = {
  network: 0xA9_FE_00_00,
  mask: 0xFF_FF_00_00,
};

const LOCAL_IPV4_RANGES: { network: number; mask: number }[] = [
  { network: 0x0A_00_00_00, mask: 0xFF_00_00_00, }, // 10.0.0.0/8
  { network: 0xAC_10_00_00, mask: 0xFF_F0_00_00, }, // 172.16.0.0/12
  { network: 0xC0_A8_00_00, mask: 0xFF_FF_00_00, }, // 192.168.0.0/16
  { network: 0x7F_00_00_00, mask: 0xFF_00_00_00, }, // 127.0.0.0/8
  LINK_LOCAL_IPV4, // 169.254.0.0/16 (link-local)
];

/** Exact cloud metadata endpoints that are never a legitimate provider host. */
const METADATA_HOSTS: Record<string, true> = {
  "100.100.100.200": true, // Alibaba Cloud metadata
  "fd00:ec2::254": true, // AWS IMDS over IPv6
  "metadata.google.internal": true, // Google Cloud metadata
};

/**
 * @param ip - IPv4 string to classify
 * @returns `true` if `ip` lies in a local/private IPv4 range (10/8, 172.16/12, 192.168/16, 127/8, 169.254/16); `false` otherwise.
 */
export function isLocalIPv4(ip: string,): boolean {
  return LOCAL_IPV4_RANGES.some((range,) => inIPv4Range(ip, range,));
}

/**
 * @param ip - IPv4 string to classify
 * @param range - network/mask pair
 * @returns `true` when the address lies inside the range
 */
function inIPv4Range(ip: string, range: { network: number; mask: number },): boolean {
  const parts = ip.split(".",);
  if (parts.length !== 4) { return false; }

  const a = parseIntOr(parts[0]!, Number.NaN,);
  const b = parseIntOr(parts[1]!, Number.NaN,);
  const c = parseIntOr(parts[2]!, Number.NaN,);
  const d = parseIntOr(parts[3]!, Number.NaN,);
  if (isNaN(a,) || isNaN(b,) || isNaN(c,) || isNaN(d,)) { return false; }

  // Use unsigned arithmetic to avoid sign extension issues
  const addr = (a * 16_777_216) + (b * 65_536) + (c * 256) + d;
  return ((addr & range.mask) >>> 0) === range.network;
}

/**
 * @param ip - IPv6 string to classify
 * @returns `true` if `ip` is loopback (`::1`), unspecified (`::`), link-local
 * (`fe80::/10`) or unique-local (`fc00::/7`); `false` otherwise.
 */
export function isLocalIPv6(ip: string,): boolean {
  const lower = stripBrackets(ip,).toLowerCase();
  if (lower === "::1" || lower === "::") { return true; }

  const embedded = embeddedIPv4(lower,);
  if (embedded) { return isLocalIPv4(embedded,); }

  // fe80::/10 spans fe80-febf; fc00::/7 spans fc00-fdff (compare the first hextet).
  const bits = firstHextet(lower,);
  if (bits === null) { return false; }
  return (bits >= 0xfe80 && bits <= 0xfebf) || (bits >= 0xfc00 && bits <= 0xfdff);
}

/**
 * @param host - a host string that may carry IPv6 brackets
 * @returns the host without its brackets
 */
function stripBrackets(host: string,): string {
  return host.startsWith("[",) && host.endsWith("]",) ? host.slice(1, -1,) : host;
}

/**
 * The IPv4 address embedded in an IPv4-mapped/compatible IPv6 literal, if any.
 * @param ip - IPv6 literal
 * @returns the dotted-quad address, or undefined when the literal carries none
 */
function embeddedIPv4(ip: string,): string | undefined {
  const lower = stripBrackets(ip,).toLowerCase();
  if (!lower.startsWith("::",)) { return undefined; }

  // IPv4-mapped and IPv4-compatible forms embed a v4 address, in either the
  // dotted form (::ffff:10.0.0.1) or the hex form URL parsing produces
  // (::ffff:a00:1). The v4 address is the last two hextets in the hex form.
  const rest = lower.slice(2,);
  const tail = rest.startsWith("ffff:",) ? rest.slice(5,) : rest;
  if (tail.includes(".",)) { return tail; }

  const hextets = tail.split(":",);
  if (hextets.length !== 2) { return undefined; }
  const high = Number(`0x${hextets[0]!}`,);
  const low = Number(`0x${hextets[1]!}`,);
  if (Number.isNaN(high,) || Number.isNaN(low,)) { return undefined; }
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/**
 * @param ip - IPv6 literal
 * @returns the value of the first hextet, or null when it is not a hex group
 */
function firstHextet(ip: string,): number | null {
  const first = (ip.split(":",)[0] ?? "").padStart(4, "0",).slice(0, 4,);
  const bits = Number(`0x${first || "0"}`,);
  return Number.isNaN(bits,) ? null : bits;
}

/**
 * Whether a hostname is a link-local or cloud-metadata target.
 *
 * These addresses are never a legitimate provider endpoint: they answer with
 * the credentials of the host itself. Loopback and RFC1918 ranges are NOT covered —
 * local inference servers (Ollama, LM Studio) are the common case.
 * @param hostname - the host part of a URL (IPv6 brackets optional)
 * @returns `true` for the link-local ranges and the known metadata endpoints
 */
export function isMetadataTarget(hostname: string,): boolean {
  const host = stripBrackets(hostname.trim().toLowerCase(),);
  if (!host) { return false; }
  if (METADATA_HOSTS[host] === true) { return true; }

  const embedded = embeddedIPv4(host,);
  if (embedded) { return inIPv4Range(embedded, LINK_LOCAL_IPV4,); }
  if (isIP(host,) === 4) { return inIPv4Range(host, LINK_LOCAL_IPV4,); }

  // fe80::/10 spans fe80-febf.
  const bits = firstHextet(host,);
  return bits !== null && bits >= 0xfe80 && bits <= 0xfebf;
}
