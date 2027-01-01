// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Animation frame/duration detection tests for assets/metadata.ts.
 * Buffers are minimal headers: only the container structure the detector
 * reads is present, no pixel data.
 */
import { describe, expect, test, } from "bun:test";
import { detectAnimation, } from "./animation-detect";
import { extractImageMetadata, } from "./metadata";

const encoder = new TextEncoder();

/**
 * @param text
 * @returns UTF-8 bytes of text
 */
function ascii(text: string,): number[] {
  return [...encoder.encode(text,),];
}

/**
 * @param value
 * @returns 32-bit big-endian bytes
 */
function u32be(value: number,): number[] {
  return [(value >>> 24) & 0xFF, (value >>> 16) & 0xFF, (value >>> 8) & 0xFF, value & 0xFF,];
}

/**
 * @param value
 * @returns 32-bit little-endian bytes
 */
function u32le(value: number,): number[] {
  return [value & 0xFF, (value >>> 8) & 0xFF, (value >>> 16) & 0xFF, (value >>> 24) & 0xFF,];
}

/**
 * @param type
 * @param data
 * @returns PNG chunk (length + type + data + placeholder CRC)
 */
function pngChunk(type: string, data: number[],): number[] {
  return [...u32be(data.length,), ...ascii(type,), ...data, 0, 0, 0, 0,];
}

const GIF_HEADER = [...ascii("GIF89a",), 1, 0, 1, 0, 0, 0, 0,];
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10,];

/**
 * @param delayCs - graphic-control delay in centiseconds
 * @returns one GIF frame (control extension + image descriptor + empty data)
 */
function gifFrame(delayCs: number,): number[] {
  return [
    0x21,
    0xF9,
    0x04,
    0x00,
    delayCs & 0xFF,
    (delayCs >>> 8) & 0xFF,
    0x00,
    0x00,
    0x2C,
    0,
    0,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    0x02,
    0x02,
    0x44,
    0x01,
    0x00,
  ];
}

/**
 * @param chunks
 * @returns RIFF/WEBP container wrapping the given chunks
 */
function webp(chunks: number[],): Uint8Array {
  const body = [...ascii("WEBP",), ...chunks,];
  return new Uint8Array([...ascii("RIFF",), ...u32le(body.length,), ...body,],);
}

/**
 * @param frames
 * @returns minimal APNG buffer with a frame count and per-frame delays
 */
function apng(frames: number,): Uint8Array {
  const fctl = (seq: number,): number[] =>
    pngChunk("fcTL", [
      ...u32be(seq,),
      ...u32be(2,),
      ...u32be(2,),
      ...u32be(0,),
      ...u32be(0,),
      0,
      1, // delay numerator
      0,
      10, // delay denominator (100ms per frame)
      0,
      0,
    ],);

  return new Uint8Array([
    ...PNG_SIGNATURE,
    ...pngChunk("IHDR", [...u32be(2,), ...u32be(2,), 8, 6, 0, 0, 0,],),
    ...pngChunk("acTL", [...u32be(frames,), ...u32be(0,),],),
    ...fctl(0,),
    ...fctl(1,),
    ...pngChunk("IEND", [],),
  ],);
}

/**
 * @param durationMs
 * @returns one WebP ANMF frame chunk
 */
function anmf(durationMs: number,): number[] {
  return [
    ...ascii("ANMF",),
    ...u32le(16,),
    0,
    0,
    0, // x
    0,
    0,
    0, // y
    1,
    0,
    0, // width - 1
    1,
    0,
    0, // height - 1
    durationMs & 0xFF,
    (durationMs >>> 8) & 0xFF,
    (durationMs >>> 16) & 0xFF,
    0, // flags
  ];
}

describe("extractImageMetadata animation", () => {
  test("GIF counts frames and sums delays", () => {
    const buf = new Uint8Array([...GIF_HEADER, ...gifFrame(10,), ...gifFrame(10,), 0x3B,],);
    const result = extractImageMetadata(buf,);
    expect(result.frames,).toBe(2,);
    expect(result.durationMs,).toBe(200,);
  });

  test("still GIF reports one frame and unknown duration", () => {
    const buf = new Uint8Array([...GIF_HEADER, ...gifFrame(0,), 0x3B,],);
    const result = extractImageMetadata(buf,);
    expect(result.frames,).toBe(1,);
    expect(result.durationMs,).toBeNull();
  });

  test("APNG reads acTL frames and fcTL delays", () => {
    const result = extractImageMetadata(apng(2,),);
    expect(result.format,).toBe("png",);
    expect(result.frames,).toBe(2,);
    expect(result.durationMs,).toBe(200,);
  });

  test("animated WebP counts ANMF frames and durations", () => {
    const vp8x = [...ascii("VP8X",), ...u32le(10,), 0x02, 0, 0, 0, 1, 0, 0, 1, 0, 0,];
    const anim = [...ascii("ANIM",), ...u32le(6,), 0, 0, 0, 0, 0, 0,];
    const result = extractImageMetadata(webp([...vp8x, ...anim, ...anmf(100,), ...anmf(100,),],),);
    expect(result.format,).toBe("webp",);
    expect(result.frames,).toBe(2,);
    expect(result.durationMs,).toBe(200,);
  });

  test("still WebP reports one frame and unknown duration", () => {
    const vp8l = [...ascii("VP8L",), ...u32le(5,), 0x2F, 0, 0, 0, 0,];
    const result = extractImageMetadata(webp(vp8l,),);
    expect(result.frames,).toBe(1,);
    expect(result.durationMs,).toBeNull();
  });

  test("malformed animation blocks degrade to a still without throwing", () => {
    const vp8x = [...ascii("VP8X",), ...u32le(10,), 0x02, 0, 0, 0, 1, 0, 0, 1, 0, 0,];
    // ANMF header claims 16 data bytes but the buffer ends after 3.
    const truncated = webp([...vp8x, ...ascii("ANMF",), ...u32le(16,), 0, 0, 0,],);
    expect(extractImageMetadata(truncated,).frames,).toBe(1,);

    // acTL header claims 8 data bytes but the buffer ends inside the length field.
    const truncatedPng = new Uint8Array([...PNG_SIGNATURE, ...u32be(8,), ...ascii("acTL",),],);
    expect(extractImageMetadata(truncatedPng,).frames,).toBe(1,);
    expect(extractImageMetadata(truncatedPng,).durationMs,).toBeNull();
  });
});

describe("detectAnimation", () => {
  test("reads a GIF directly and degrades a malformed block to a still", () => {
    const gif = new Uint8Array([...GIF_HEADER, ...gifFrame(10,), ...gifFrame(10,), 0x3B,],);
    expect(detectAnimation(gif, "gif",),).toEqual({ frames: 2, durationMs: 200, },);

    // ANMF header claims 16 data bytes but the buffer ends after 3.
    const truncated = webp([
      ...ascii("VP8X",),
      ...u32le(10,),
      0x02,
      0,
      0,
      0,
      1,
      0,
      0,
      1,
      0,
      0,
      ...ascii("ANMF",),
      ...u32le(16,),
      0,
      0,
      0,
    ],);

    expect(detectAnimation(truncated, "webp",),).toEqual({ frames: 1, durationMs: null, },);
  });
});
