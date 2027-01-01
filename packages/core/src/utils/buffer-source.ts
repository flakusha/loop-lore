// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * BufferSource helpers for WebCrypto calls.
 *
 * Bun's typed-array generics do not line up with the DOM `BufferSource`
 * union, so every `crypto.subtle` call needs the bytes retyped as
 * `Uint8Array<ArrayBuffer>`. Two variants:
 *
 * - `toBufferSource` — a re-type only; the bytes are NOT copied. Use it when
 *   the caller owns the array and passes it straight into WebCrypto.
 * - `toBufferSourceCopy` — copies into a fresh `ArrayBuffer` first. Use it
 *   when the caller must not share memory with the input (e.g. key material
 *   that is zeroized or reused afterwards).
 */

/**
 * Retype bytes for WebCrypto without copying them.
 * @param arr - bytes to pass to `crypto.subtle`
 * @returns the same bytes typed as a fixed ArrayBuffer view
 */
export function toBufferSource(arr: Uint8Array,): Uint8Array<ArrayBuffer> {
  return arr as unknown as Uint8Array<ArrayBuffer>;
}

/**
 * Copy bytes into a fresh `ArrayBuffer` and retype them for WebCrypto.
 * @param bytes - bytes to copy
 * @returns a fresh `Uint8Array<ArrayBuffer>` (no shared memory with the caller)
 */
export function toBufferSourceCopy(bytes: Uint8Array,): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength,);
  copy.set(bytes,);
  return copy as Uint8Array<ArrayBuffer>;
}
