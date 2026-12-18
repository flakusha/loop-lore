// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Stable content hashing for RAG document and chunk identity.
 *
 * Reuses the repo's BLAKE3 helper (native implementation with a TS fallback)
 * instead of node crypto: one 256-bit digest on every platform, already a
 * dependency, and it only changes when the content changes.
 */
import { blake3Hash, } from "../../native/blake3";

const encoder = new TextEncoder();

/**
 * Hex-encoded BLAKE3 digest of a string's UTF-8 bytes.
 * @param text - Content to hash.
 * @returns 64-character lowercase hex digest.
 */
export function hashText(text: string,): string {
  let hex = "";
  for (const byte of blake3Hash(encoder.encode(text,),)) {
    hex += byte.toString(16,).padStart(2, "0",);
  }

  return hex;
}
