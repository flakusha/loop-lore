// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TOTP primitives (RFC 6238 over the RFC 4226 HOTP core) — pure functions
 * on top of `node:crypto`, no dependency.
 *
 * One fixed profile, the one every authenticator app defaults to: HMAC-SHA-1,
 * 30 s steps, 6 digits, T0 = 0. Verification accepts a ±1 step window for
 * clock drift and compares in constant time.
 */
import { createHmac, randomBytes, timingSafeEqual, } from "node:crypto";

/** Step length in seconds (RFC 6238 `X`). */
export const TOTP_STEP_SECONDS = 30;

/** Code length in digits. */
export const TOTP_DIGITS = 6;

/** Steps of clock drift accepted on each side of the current step. */
export const TOTP_WINDOW = 1;

/** Shared-secret entropy in bytes — the 160 bits RFC 4226 recommends. */
export const TOTP_SECRET_BYTES = 20;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * Decode RFC 4648 base32.
 * @param input - Base32 text; case-insensitive, `=` padding optional, whitespace and `-` ignored.
 * @returns The decoded bytes.
 * @throws {RangeError} When `input` holds a character outside the base32 alphabet.
 */
export function base32Decode(input: string,): Uint8Array {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "",);
  if (!/^[A-Z2-7]*$/.test(clean,)) { throw new RangeError("Invalid base32 character",); }

  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    buffer = ((buffer << 5) | BASE32_ALPHABET.indexOf(char,)) & 0x3fff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 0xff,);
    }
  }

  return Uint8Array.from(bytes,);
}

/**
 * Encode bytes as unpadded RFC 4648 base32.
 * @param bytes - Raw bytes.
 * @returns The base32 text.
 */
export function base32Encode(bytes: Uint8Array,): string {
  let text = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += BASE32_ALPHABET[(buffer >>> bits) & 31];
    }
  }

  if (bits > 0) { text += BASE32_ALPHABET[(buffer << (5 - bits)) & 31]; }
  return text;
}

/**
 * Compute the RFC 4226 HOTP code.
 * @param key - Shared secret.
 * @param counter - Moving factor, as an unsigned 64-bit big-endian integer.
 * @param digits - Code length; 6 unless a caller needs the RFC vectors.
 * @returns The zero-padded code.
 */
export function hotp(key: Uint8Array, counter: number, digits = TOTP_DIGITS,): string {
  const message = Buffer.alloc(8,);
  message.writeBigUInt64BE(BigInt(counter,),);
  const digest = createHmac("sha1", key,).update(message,).digest();
  // Dynamic truncation: the low nibble of the digest picks a 31-bit window.
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) | digest[offset + 3]!;

  return String(binary % 10 ** digits,).padStart(digits, "0",);
}

/**
 * The RFC 6238 time step containing `nowMs`.
 * @param nowMs - Epoch milliseconds.
 * @returns The step counter.
 */
function totpCounter(nowMs: number,): number {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS,);
}

/**
 * Compute the RFC 6238 TOTP code for the step containing `nowMs`.
 * @param key - Shared secret.
 * @param nowMs - Epoch milliseconds.
 * @param digits - Code length; 6 unless a caller needs the RFC vectors.
 * @returns The zero-padded code.
 */
export function totp(key: Uint8Array, nowMs: number, digits = TOTP_DIGITS,): string {
  return hotp(key, totpCounter(nowMs,), digits,);
}

/**
 * Whether `code` has the shape of a TOTP code for the fixed profile.
 * @param code - Submitted text.
 * @returns True for exactly `TOTP_DIGITS` digits.
 */
export function isTotpCode(code: string,): boolean {
  return code.length === TOTP_DIGITS && /^\d+$/.test(code,);
}

/**
 * Match a submitted code against the steps within `TOTP_WINDOW` of `nowMs`.
 * Every candidate step is computed and compared — there is no early exit,
 * so the time taken does not reveal which step matched.
 * @param key - Shared secret.
 * @param code - Submitted code; anything but `TOTP_DIGITS` digits never matches.
 * @param nowMs - Epoch milliseconds.
 * @returns The matched step, or null when no step in the window matches.
 */
export function matchTotp(key: Uint8Array, code: string, nowMs: number,): number | null {
  if (!isTotpCode(code,)) { return null; }

  const current = totpCounter(nowMs,);
  const submitted = Buffer.from(code, "utf8",);
  let matched: number | null = null;
  for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step++) {
    if (step < 0) { continue; }
    const candidate = Buffer.from(hotp(key, step,), "utf8",);
    if (timingSafeEqual(submitted, candidate,) && matched === null) { matched = step; }
  }

  return matched;
}

/** */
export interface OtpauthOptions {
  /** Account name shown after the issuer in the authenticator entry. */
  account: string;
  issuer: string;
  /** The base32 shared secret. */
  secret: string;
}

/**
 * Build the `otpauth://totp` URI an authenticator scans (Key-Uri Format).
 * @param options - Issuer, account and base32 secret.
 * @returns The URI carrying the fixed profile's algorithm, digits and period.
 */
export function buildOtpauthUri(options: OtpauthOptions,): string {
  const label = `${encodeURIComponent(options.issuer,)}:${encodeURIComponent(options.account,)}`;
  const query = new URLSearchParams({
    secret: options.secret,
    issuer: options.issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS,),
    period: String(TOTP_STEP_SECONDS,),
  },);

  return `otpauth://totp/${label}?${query}`;
}

/**
 * Draw random bytes from the platform CSPRNG.
 * @param size - Number of bytes.
 * @returns The random bytes.
 */
function csprng(size: number,): Uint8Array {
  return new Uint8Array(randomBytes(size,),);
}

/**
 * Generate a fresh shared secret as unpadded base32.
 * @param random - Entropy source; defaults to the platform CSPRNG.
 * @returns `TOTP_SECRET_BYTES` bytes of entropy as base32.
 */
export function generateTotpSecret(random: (size: number,) => Uint8Array = csprng,): string {
  return base32Encode(random(TOTP_SECRET_BYTES,),);
}
