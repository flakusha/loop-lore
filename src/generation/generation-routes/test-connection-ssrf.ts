// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { lookup as dnsLookup, } from "node:dns/promises";
import { isIP, } from "node:net";

/** Thrown when a probe target is blocked by the SSRF guard. */
export class ProbeUrlBlockedError extends Error {
  /**
   * @param message - safe, operator-facing reason (no secrets, no full credentials)
   */
  constructor(message: string,) {
    super(message,);
    this.name = "ProbeUrlBlockedError";
  }
}

/** DNS lookup signature injectable for tests (no real network in unit tests). */
export type ProbeLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<readonly { address: string; family: number }[]>;

const DEFAULT_LOOKUP: ProbeLookup = async (hostname, options,) => await dnsLookup(hostname, options,);

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.",
  "metadata.google.internal",
  "metadata.google.internal.",
  "metadata",
  "metadata.",
],);

/**
 * Parse an IPv4 literal into octets.
 * @param address
 * @returns octets or undefined when not a plain dotted IPv4 literal
 */
function parseIpv4(address: string,): [number, number, number, number,] | undefined {
  const parts = address.split(".",);
  if (parts.length !== 4) { return undefined; }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part,)) { return undefined; }
    const value = Number(part,);
    if (value < 0 || value > 255) { return undefined; }
    octets.push(value,);
  }

  const [a, b, c, d,] = octets;
  if (a === undefined || b === undefined || c === undefined || d === undefined) { return undefined; }
  return [a, b, c, d,];
}

/**
 * @param value
 * @param bits
 * @returns true when value has the given IPv4 prefix length
 */
function ipv4InCidr(
  address: [number, number, number, number,],
  prefix: [number, number, number, number,],
  bits: number,
): boolean {
  const ip = ((address[0] << 24) | (address[1] << 16) | (address[2] << 8) | address[3]) >>> 0;
  const net = ((prefix[0] << 24) | (prefix[1] << 16) | (prefix[2] << 8) | prefix[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ip & mask) === (net & mask);
}

/**
 * @param address
 * @returns true when the IPv4 address is blocked for outbound probes
 */
function isBlockedIpv4(address: string,): boolean {
  const octets = parseIpv4(address,);
  if (!octets) { return true; }

  if (ipv4InCidr(octets, [0, 0, 0, 0,], 8,)) { return true; }
  if (ipv4InCidr(octets, [10, 0, 0, 0,], 8,)) { return true; }
  if (ipv4InCidr(octets, [100, 64, 0, 0,], 10,)) { return true; }
  if (ipv4InCidr(octets, [127, 0, 0, 0,], 8,)) { return true; }
  if (ipv4InCidr(octets, [169, 254, 0, 0,], 16,)) { return true; }
  if (ipv4InCidr(octets, [172, 16, 0, 0,], 12,)) { return true; }
  if (ipv4InCidr(octets, [192, 168, 0, 0,], 16,)) { return true; }
  if (ipv4InCidr(octets, [198, 18, 0, 0,], 15,)) { return true; }
  if (ipv4InCidr(octets, [224, 0, 0, 0,], 4,)) { return true; }
  if (ipv4InCidr(octets, [240, 0, 0, 0,], 4,)) { return true; }

  return false;
}

/**
 * Parse a validated hex string to a number.
 * @param value
 * @returns parsed number, or NaN when invalid
 */
function parseHex(value: string,): number {
  let out = 0;
  for (const char of value.toLowerCase()) {
    const code = char.charCodeAt(0,);
    let digit = -1;
    if (code >= 48 && code <= 57) {
      digit = code - 48;
    } else if (code >= 97 && code <= 102) {
      digit = code - 87;
    }

    if (digit < 0) { return Number.NaN; }
    out = out * 16 + digit;
  }

  return out;
}

/**
 * Extract an IPv4-mapped IPv6 address (`::ffff:x.x.x.x` or `::ffff:hhhh:hhhh`).
 * @param address
 * @returns mapped IPv4 dotted string, or undefined
 */
function mappedIpv4(address: string,): string | undefined {
  const lower = address.toLowerCase();

  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower,);
  if (dotted?.[1]) { return dotted[1]; }

  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower,);
  if (!hex?.[1] || !hex[2]) { return undefined; }

  const hi = parseHex(hex[1],);
  const lo = parseHex(hex[2],);
  if (!Number.isFinite(hi,) || !Number.isFinite(lo,)) { return undefined; }
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * @param address
 * @returns 16-byte array or undefined when not a valid IPv6 literal
 */
function parseIpv6(address: string,): Uint8Array | undefined {
  const lower = address.toLowerCase();

  const embedded = /^(.*):(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower,);
  let head = lower;
  let tailOctets: [number, number, number, number,] | undefined;
  if (embedded?.[1] !== undefined && embedded[2]) {
    tailOctets = parseIpv4(embedded[2],);
    if (!tailOctets) { return undefined; }
    head = embedded[1];
  }

  const halves = head.split("::",);
  if (halves.length > 2) { return undefined; }

  /**
   * @param part
   * @returns hextet values
   */
  function parseHextets(part: string,): number[] | undefined {
    if (part === "") { return []; }
    const pieces = part.split(":",);
    const out: number[] = [];
    for (const piece of pieces) {
      if (piece === "" || !/^[0-9a-f]{1,4}$/.test(piece,)) { return undefined; }
      const hextet = parseHex(piece,);
      if (!Number.isFinite(hextet,)) { return undefined; }
      out.push(hextet,);
    }

    return out;
  }

  const left = parseHextets(halves[0] ?? "",);
  const right = halves.length === 2 ? parseHextets(halves[1] ?? "",) : [];
  if (!left || !right) { return undefined; }

  const tailHextets = tailOctets
    ? [((tailOctets[0] << 8) | tailOctets[1]) >>> 0, ((tailOctets[2] << 8) | tailOctets[3]) >>> 0,]
    : [];

  const total = left.length + right.length + tailHextets.length;
  if (halves.length === 1 && total !== 8) { return undefined; }
  if (halves.length === 2 && total > 8) { return undefined; }

  const fill = 8 - total;
  const hextets = [...left, ...Array.from({ length: fill, }, () => 0,), ...right, ...tailHextets,];
  if (hextets.length !== 8) { return undefined; }

  const bytes = new Uint8Array(16,);
  for (let i = 0; i < 8; i++) {
    const value = hextets[i] ?? 0;
    bytes[i * 2] = (value >> 8) & 0xff;
    bytes[i * 2 + 1] = value & 0xff;
  }

  return bytes;
}

/**
 * @param bytes
 * @param prefix
 * @param bits
 * @returns true when IPv6 bytes match the prefix length
 */
function ipv6InCidr(bytes: Uint8Array, prefix: Uint8Array, bits: number,): boolean {
  const fullBytes = Math.floor(bits / 8,);
  for (let i = 0; i < fullBytes; i++) {
    if (bytes[i] !== prefix[i]) { return false; }
  }

  const rem = bits % 8;
  if (rem === 0) { return true; }
  const mask = (0xff << (8 - rem)) & 0xff;
  return ((bytes[fullBytes] ?? 0) & mask) === ((prefix[fullBytes] ?? 0) & mask);
}

/**
 * @param address
 * @returns true when the IPv6 address is blocked for outbound probes
 */
function isBlockedIpv6(address: string,): boolean {
  const bytes = parseIpv6(address,);
  if (!bytes) { return true; }

  let allZero = true;
  for (const byte of bytes) {
    if (byte !== 0) {
      allZero = false;
      break;
    }
  }

  if (allZero) { return true; }

  let loopback = true;
  for (let i = 0; i < 15; i++) {
    if (bytes[i] !== 0) {
      loopback = false;
      break;
    }
  }

  if (loopback && bytes[15] === 1) { return true; }

  const fc00 = new Uint8Array(16,);
  fc00[0] = 0xfc;
  if (ipv6InCidr(bytes, fc00, 7,)) { return true; }

  const fe80 = new Uint8Array(16,);
  fe80[0] = 0xfe;
  fe80[1] = 0x80;
  if (ipv6InCidr(bytes, fe80, 10,)) { return true; }

  const ff00 = new Uint8Array(16,);
  ff00[0] = 0xff;
  if (ipv6InCidr(bytes, ff00, 8,)) { return true; }

  const mapped = mappedIpv4(address,);
  if (mapped) { return isBlockedIpv4(mapped,); }

  const isMappedPrefix = bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0 &&
    bytes[4] === 0 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 0 &&
    bytes[8] === 0 && bytes[9] === 0 && bytes[10] === 0xff && bytes[11] === 0xff;

  if (isMappedPrefix) {
    const ipv4 = `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
    return isBlockedIpv4(ipv4,);
  }

  return false;
}

/**
 * @param hostname - URL hostname (without brackets for IPv6)
 * @returns true when the hostname is a blocked literal name or IP
 */
export function isBlockedProbeHostname(hostname: string,): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/, "",);
  if (BLOCKED_HOSTNAMES.has(normalized,)) { return true; }
  if (normalized.endsWith(".localhost",) || normalized === "localhost") { return true; }
  return isBlockedIpLiteral(normalized,);
}

/**
 * @param address - IP literal (IPv4 or IPv6, without brackets)
 * @returns true when the IP literal is in a blocked range
 */
export function isBlockedIpLiteral(address: string,): boolean {
  const kind = isIP(address,);
  if (kind === 4) { return isBlockedIpv4(address,); }
  if (kind === 6) { return isBlockedIpv6(address,); }
  return false;
}

/**
 * Validate a user-influenced probe target and resolve its DNS to block
 * private/reserved destinations. Only http/https URLs with public,
 * resolvable hosts are allowed.
 * @param raw - raw URL string from settings/body
 * @param deps - injectable DNS lookup for tests
 * @throws {ProbeUrlBlockedError} when the URL is missing, malformed, non-http(s), credentialed, or resolves to a blocked target
 * @returns parsed URL object for the validated target
 */
export async function assertProbeUrl(
  raw: string,
  deps?: { lookup?: ProbeLookup },
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(raw,);
  } catch {
    throw new ProbeUrlBlockedError("Probe URL is invalid.",);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ProbeUrlBlockedError("Probe URL must use http or https.",);
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new ProbeUrlBlockedError("Probe URL must not include credentials.",);
  }

  const hostname = parsed.hostname;
  if (!hostname) {
    throw new ProbeUrlBlockedError("Probe URL must include a host.",);
  }

  const bareHost = hostname.startsWith("[",) && hostname.endsWith("]",)
    ? hostname.slice(1, -1,)
    : hostname;

  if (isBlockedProbeHostname(bareHost,)) {
    throw new ProbeUrlBlockedError("Probe target is not allowed.",);
  }

  if (isIP(bareHost,) === 0) {
    const lookup = deps?.lookup ?? DEFAULT_LOOKUP;
    let records: readonly { address: string; family: number }[];
    try {
      records = await lookup(bareHost, { all: true, verbatim: true, },);
    } catch {
      throw new ProbeUrlBlockedError("Probe target hostname could not be resolved.",);
    }

    if (records.length === 0) {
      throw new ProbeUrlBlockedError("Probe target hostname could not be resolved.",);
    }

    for (const record of records) {
      if (isBlockedIpLiteral(record.address,)) {
        throw new ProbeUrlBlockedError("Probe target is not allowed.",);
      }
    }
  }

  return parsed;
}
