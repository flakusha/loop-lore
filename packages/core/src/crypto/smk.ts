// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * SMK (Server Master Key) Loading
 *
 * Derives a 256-bit AES-GCM CryptoKey from SERVER_ENCRYPTION_KEY env var.
 * Loaded once at startup, accessible via getSmk() throughout the app.
 *
 * In dev mode (no SMK + required=false), returns null — encryption skipped.
 * In prod mode (no SMK + required=true), throws — startup failure.
 */

import type { EncryptionConfig, } from "../config/schema";
import { getChildLogger, } from "../logger";

const SMK_SALT = "loop-lore-smk-v1";
const SMK_INFO = "loop-lore-smk-derive";

// Module-level SMK holder — set once at startup
const smkState = { activeSmk: null as CryptoKey | null, };

/**
 * The server master key is not loaded, so a `standard`-tier write cannot be
 * stored encrypted. Fail closed: never store such a write as plaintext.
 */
export class SmkMissingError extends Error {
  /**
   * @param options
   */
  constructor(options?: ErrorOptions,) {
    super(
      "SERVER_ENCRYPTION_KEY (encryption.serverEncryptionKey) is not set: the server master key is " +
        "required to write to standard-tier chats. Set it and restart, or create the chat with " +
        'encryptionLevel "none".',
      options,
    );
    this.name = "SmkMissingError";
  }
}

/**
 * Load the SMK at startup and store it globally. Warns when no key is loaded:
 * new chats default to the `standard` tier and their writes are refused.
 * Call once from server entry point.
 * @param config
 * @returns Promise<unknown>
 */
export async function initSmk(config: EncryptionConfig,): Promise<void> {
  smkState.activeSmk = await loadSmk(config,);
  if (!smkState.activeSmk) {
    getChildLogger("crypto",)?.warn(
      "SERVER_ENCRYPTION_KEY is not set: new chats default to the standard tier and writes to them are refused " +
        "(set SERVER_ENCRYPTION_KEY / encryption.serverEncryptionKey and restart)",
    );
  }
}

/**
 * Get the loaded SMK. Returns null if encryption is disabled (dev mode).
 * @returns void
 */
export function getSmk(): CryptoKey | null {
  return smkState.activeSmk;
}

/**
 * Check whether message encryption is active.
 * @returns void
 */
export function isEncryptionEnabled(): boolean {
  return smkState.activeSmk !== null;
}

/**
 * Load and derive the Server Master Key.
 * @param config
 * @returns A CryptoKey (AES-256-GCM) or null if encryption disabled.
 * @throws If SMK is required but not configured.
 */
async function loadSmk(config: EncryptionConfig,): Promise<CryptoKey | null> {
  const rawHex = config.serverEncryptionKey?.trim();

  if (!rawHex) {
    if (config.required) {
      throw new TypeError(
        "SERVER_ENCRYPTION_KEY is required but not set. " +
          "Set ENCRYPTION_REQUIRED=false for dev mode (encryption disabled).",
      );
    }

    return null; // Dev mode — no encryption
  }

  // Accept hex (64 chars = 32 bytes = 256 bits) or raw key material
  const rawBytes = hexToBytes(rawHex,);
  if (rawBytes.length !== 32) {
    throw new TypeError(
      `SERVER_ENCRYPTION_KEY must be 64 hex chars (32 bytes, 256 bits). Got ${rawBytes.length} bytes.`,
    );
  }

  // Derive AES-256-GCM key via HKDF for clean key separation
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    rawBytes as unknown as Uint8Array<ArrayBuffer>,
    "HKDF",
    false,
    ["deriveKey",],
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode(SMK_SALT,),
      info: new TextEncoder().encode(SMK_INFO,),
    },
    keyMaterial,
    { name: "AES-GCM", length: 256, },
    false,
    ["encrypt", "decrypt",],
  );
}

/**
 * Parse a hex string (with optional `-` / whitespace separators) into raw bytes.
 * @param hex - hex string (even length after stripping separators)
 * @returns parsed bytes.
 * @throws {TypeError} when the cleaned hex has odd length or contains non-hex characters.
 */
function hexToBytes(hex: string,): Uint8Array {
  const cleaned = hex.replaceAll("-", "",).replaceAll(/\s/g, "",);
  if (cleaned.length % 2 !== 0) { throw new TypeError("Hex string must have even length",); }
  const bytes = new Uint8Array(cleaned.length / 2,);
  for (let index = 0; index < bytes.length; index++) {
    const val = Number.parseInt(cleaned.slice(index * 2, index * 2 + 2,), 16,);
    if (Number.isNaN(val,)) {
      throw new TypeError(
        `Invalid hex byte at position ${index * 2}: "${cleaned.slice(index * 2, index * 2 + 2,)}"`,
      );
    }

    bytes[index] = val;
  }

  return bytes;
}
