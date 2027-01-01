// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic text chunking for RAG ingestion.
 *
 * Pure function: the same text and options always produce the same chunks,
 * so content-hash keyed ids stay stable across runs and machines. Each
 * window prefers a natural boundary (paragraph, line, sentence, word) in its
 * second half and falls back to a hard cut for unbroken text. Overlapping
 * windows are word-aligned so a chunk never starts mid-word.
 */
import { estimateTokens, } from "../../chat/token-utils";

/** Default chunk ceiling in characters (roughly 300 tokens of English). */
export const DEFAULT_MAX_CHUNK_CHARS = 1200;
/** Default characters repeated from the previous chunk. */
export const DEFAULT_OVERLAP_CHARS = 200;

/** Chunking knobs. */
export interface ChunkOptions {
  maxChars?: number;
  overlapChars?: number;
}

/** One chunk with offsets into the original text. */
export interface TextChunk {
  /** Zero-based position in the document. */
  index: number;
  /** Trimmed chunk text. */
  content: string;
  /** Offset of the first content character in the source text. */
  startOffset: number;
  /** Offset one past the last content character. */
  endOffset: number;
  /** Rough token count of `content`. */
  tokenEstimate: number;
}

/** Boundary markers in preference order, with how far past the match the chunk ends. */
const BOUNDARIES: ReadonlyArray<readonly [string, number,]> = [
  ["\n\n", 2,],
  ["\n", 1,],
  [". ", 1,],
  ["! ", 1,],
  ["? ", 1,],
  [" ", 1,],
];

/**
 * Last natural boundary inside the second half of `[from, to)`, or `to`.
 * @param text
 * @param from
 * @param to
 */
function findBoundary(text: string, from: number, to: number,): number {
  const min = from + Math.floor((to - from) / 2,);
  const window = text.slice(min, to,);
  for (const [needle, past,] of BOUNDARIES) {
    const at = window.lastIndexOf(needle,);
    if (at >= 0) { return min + at + past; }
  }

  return to;
}

/**
 * Start of the next window: back off by the overlap, then snap forward to a
 * word start inside the current window. Falls back to `end` (no overlap).
 * @param text
 * @param start
 * @param end
 * @param overlap
 */
function nextWindowStart(text: string, start: number, end: number, overlap: number,): number {
  let next = end - overlap;
  if (next <= start) { return end; }
  while (next < end && !/\s/u.test(text[next] ?? "",)) { next++; }
  while (next < end && /\s/u.test(text[next] ?? "",)) { next++; }

  return next > start && next < end ? next : end;
}

/**
 * Split text into overlapping, boundary-aligned chunks.
 * @param text - Source text.
 * @param opts - Size and overlap (clamped to sane values).
 * @returns Chunks in document order; empty for blank input.
 */
export function chunkText(text: string, opts: ChunkOptions = {},): TextChunk[] {
  if (!text.trim()) { return []; }
  const maxChars = Math.max(1, Math.floor(opts.maxChars ?? DEFAULT_MAX_CHUNK_CHARS,),);
  const overlap = Math.min(
    Math.max(0, Math.floor(opts.overlapChars ?? DEFAULT_OVERLAP_CHARS,),),
    maxChars - 1,
  );

  const chunks: TextChunk[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length,);
    if (end < text.length) { end = findBoundary(text, start, end,); }

    // Trim the window but keep offsets exact against the original text.
    const raw = text.slice(start, end,);
    const contentStart = start + (raw.length - raw.trimStart().length);
    const contentEnd = end - (raw.length - raw.trimEnd().length);
    const content = text.slice(contentStart, contentEnd,);
    if (content) {
      chunks.push({
        index: chunks.length,
        content,
        startOffset: contentStart,
        endOffset: contentEnd,
        tokenEstimate: estimateTokens(content,),
      },);
    }

    if (end >= text.length) { break; }
    start = nextWindowStart(text, start, end, overlap,);
  }

  return chunks;
}
