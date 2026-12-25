// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic hashed embedding for the offline RAG eval.
 *
 * The eval must be reproducible on any machine with no model or network, so
 * text is embedded by hashing its NFKC-lowercased tokens into a fixed-size
 * signed bag-of-words vector and L2-normalising it. `seed` is the one
 * randomised knob: the same seed and text always yield the same vector.
 */

/** Vector width; small on purpose - the eval corpus is a few dozen passages. */
export const EVAL_EMBED_DIM = 64;

const TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;

/** FNV-1a over one token's code points, salted with the eval seed. */
function hashToken(token: string, seed: number,): number {
  let hash = (FNV_OFFSET ^ seed) >>> 0;
  for (const char of token) {
    hash ^= char.codePointAt(0,) ?? 0;
    hash = Math.imul(hash, FNV_PRIME,);
  }

  return hash >>> 0;
}

/**
 * Embed text deterministically.
 * @param text - input text
 * @param dims - vector width
 * @param seed - hash salt; changing it changes every vector
 * @returns unit vector (all-zero for text with no tokens)
 */
export function hashEmbed(text: string, dims = EVAL_EMBED_DIM, seed = 7,): Float32Array {
  const vector = new Float32Array(dims,);
  const tokens = text.normalize("NFKC",).toLowerCase().match(TOKEN_PATTERN,) ?? [];

  for (const token of tokens) {
    const hash = hashToken(token, seed,);
    const index = hash % dims;
    const sign = (hash & 0x80000000) === 0 ? 1 : -1;
    vector[index] = (vector[index] ?? 0) + sign;
  }

  let norm = 0;
  for (const value of vector) { norm += value * value; }
  if (norm === 0) { return vector; }

  const inverse = 1 / Math.sqrt(norm,);
  for (let index = 0; index < dims; index++) {
    vector[index] = (vector[index] ?? 0) * inverse;
  }

  return vector;
}
