// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Header-level animation detection for image buffers.
 *
 * Reads container headers and frame-control blocks only (no pixel decode):
 * GIF image descriptors + graphic-control delays, APNG acTL/fcTL chunks,
 * WebP ANMF frame chunks. Stills report one frame and an unknown duration.
 */
import { readUint32BE, readUint32LE, } from "./alpha-detect";

/** Frame count and total animation duration read from image headers. */
export interface AnimationInfo {
  /** Number of frames; `1` for stills and malformed animation blocks. */
  frames: number;
  /** Total loop duration in milliseconds, or `null` when unknown. */
  durationMs: number | null;
}

const STILL: AnimationInfo = { frames: 1, durationMs: null, };

const ACTL = 0x61_63_54_4C; // 'acTL'
const FCTL = 0x66_63_54_4C; // 'fcTL'
const IEND = 0x49_45_4E_44; // 'IEND'

/**
 * Skip a chain of GIF data sub-blocks (terminated by a zero-length block).
 * @param buf
 * @param offset - start of the first sub-block
 * @returns offset just past the terminator
 */
function skipGifSubBlocks(buf: Uint8Array, offset: number,): number {
  while (offset < buf.length) {
    const size = buf[offset]!;
    offset++;
    if (size === 0) { break; }
    offset += size;
  }

  return offset;
}

/**
 * GIF: count image descriptors and sum graphic-control delays.
 * @param buf
 * @returns animation info
 */
function detectGifAnimation(buf: Uint8Array,): AnimationInfo {
  if (buf.length < 13) { return STILL; }

  let offset = 13;
  const lsdPacked = buf[10]!;
  if ((lsdPacked & 0x80) !== 0) { offset += 3 * (1 << ((lsdPacked & 0x07) + 1)); }

  let frames = 0;
  let totalCs = 0;
  let pendingCs = 0;
  let hasDelay = false;

  while (offset < buf.length) {
    const block = buf[offset]!;

    if (block === 0x3B) { break; } // trailer

    if (block === 0x21) {
      // Extension: 0x21 <label> <sub-blocks...>
      if (buf[offset + 1] === 0xF9 && offset + 7 < buf.length && buf[offset + 2]! >= 4) {
        pendingCs = buf[offset + 4]! | (buf[offset + 5]! << 8);
      }

      offset = skipGifSubBlocks(buf, offset + 2,);
      continue;
    }

    if (block === 0x2C && offset + 10 <= buf.length) {
      frames++;
      if (pendingCs > 0) {
        totalCs += pendingCs;
        hasDelay = true;
      }

      pendingCs = 0;
      const imgPacked = buf[offset + 9]!;
      offset += 10;
      if ((imgPacked & 0x80) !== 0) { offset += 3 * (1 << ((imgPacked & 0x07) + 1)); }
      offset++; // LZW minimum code size
      offset = skipGifSubBlocks(buf, offset,);
      continue;
    }

    break; // unknown block: malformed
  }

  return { frames: Math.max(1, frames,), durationMs: hasDelay ? totalCs * 10 : null, };
}

/**
 * APNG: acTL frame count plus summed fcTL delays.
 * @param buf
 * @returns animation info
 */
function detectPngAnimation(buf: Uint8Array,): AnimationInfo {
  let offset = 8;
  let frames = 0;
  let durationMs = 0;
  let hasActl = false;
  let hasFctl = false;

  while (offset + 8 <= buf.length) {
    const chunkLen = readUint32BE(buf, offset,);
    const chunkType = readUint32BE(buf, offset + 4,);
    const dataStart = offset + 8;

    if (chunkType === IEND) { break; }

    if (chunkType === ACTL && chunkLen >= 4 && dataStart + 4 <= buf.length) {
      frames = readUint32BE(buf, dataStart,);
      hasActl = true;
    } else if (chunkType === FCTL && chunkLen >= 24 && dataStart + 24 <= buf.length) {
      const delayNum = (buf[dataStart + 20]! << 8) | buf[dataStart + 21]!;
      const delayDen = ((buf[dataStart + 22]! << 8) | buf[dataStart + 23]!) || 100;
      durationMs += Math.round((delayNum / delayDen) * 1000,);
      hasFctl = true;
    }

    if (chunkLen > buf.length) { break; } // truncated/corrupt length
    offset = dataStart + chunkLen + 4;
  }

  if (!hasActl) { return STILL; }
  return { frames: Math.max(1, frames,), durationMs: hasFctl ? durationMs : null, };
}

/**
 * WebP: count ANMF frame chunks and sum their 24-bit durations.
 * @param buf
 * @returns animation info
 */
function detectWebpAnimation(buf: Uint8Array,): AnimationInfo {
  if (buf.length < 12) { return STILL; }

  let offset = 12;
  let frames = 0;
  let durationMs = 0;

  while (offset + 8 <= buf.length) {
    const tag = new TextDecoder().decode(buf.slice(offset, offset + 4,),);
    const chunkSize = readUint32LE(buf, offset + 4,);

    if (tag === "ANMF" && offset + 8 + 16 <= buf.length) {
      frames++;
      durationMs += buf[offset + 20]! | (buf[offset + 21]! << 8) | (buf[offset + 22]! << 16);
    }

    const chunkEnd = offset + 8 + chunkSize;
    if (chunkEnd <= offset) { break; }
    offset = chunkEnd;
    if (chunkSize % 2 !== 0) { offset++; }
  }

  if (frames === 0) { return STILL; }
  return { frames, durationMs: durationMs > 0 ? durationMs : null, };
}

/**
 * Detect animation frames and duration from a container header.
 * @param buf
 * @param format - container format already identified by the caller
 * @returns animation info; stills and malformed blocks report one frame
 */
export function detectAnimation(buf: Uint8Array, format: "png" | "webp" | "gif",): AnimationInfo {
  switch (format) {
    case "png":
      return detectPngAnimation(buf,);
    case "webp":
      return detectWebpAnimation(buf,);
    case "gif":
      return detectGifAnimation(buf,);
  }
}
