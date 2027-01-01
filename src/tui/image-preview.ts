// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Kitty graphics-protocol inline-image encoder (IMG-P2).
 *
 * Pure: bytes and parameters in, escape-sequence strings out. No I/O, no
 * clock, no env reads — the TUI host decides when/where to write the result
 * (see asset-view.ts and the clipboard writer for the same split). Only PNG
 * (`f=100`) and raw RGBA (`f=32`) payloads are supported; that is what the
 * kitty graphics protocol accepts as image data.
 */

import { type TerminalImageProtocol, } from "./image-protocol";
import { encodeSixelNow, } from "./pi";

/** Maximum base64 payload bytes carried by a single APC escape. */
export const KITTY_CHUNK_LIMIT = 4096;

/** Maximum base64 payload bytes carried by a single OSC 1337 escape. */
export const ITERM_CHUNK_LIMIT = 4096;

/** Kitty transmission formats this encoder can emit. */
export type KittyFormat = 100 | 32;

/** Options for {@linkcode encodeKittyImage}. */
export interface KittyImageOptions {
  /** Transmission format: 100 (PNG data, default) or 32 (raw RGBA). */
  format?: KittyFormat;
  /** Image width in pixels; required for format 32. */
  width?: number;
  /** Image height in pixels; required for format 32. */
  height?: number;
  /** Kitty quiet mode: 0 (default, reports), 1, or 2 (silent). */
  quiet?: 0 | 1 | 2;
}

/**
 * Base64-encode `bytes` and split it into kitty APC escapes, chunked so no
 * single escape's payload exceeds {@linkcode KITTY_CHUNK_LIMIT}. The first
 * escape carries the transmission header; continuations carry only the `m`
 * flag.
 * @param bytes - image payload (PNG bytes, or raw RGBA for format 32)
 * @param options - format, dimensions (format 32) and quiet mode
 * @returns one string per escape, in transmit order
 * @throws when format 32 is requested without positive integer dimensions, or
 * when the payload is empty
 */
export function encodeKittyImage(bytes: Uint8Array, options: KittyImageOptions = {},): string[] {
  const format = options.format ?? 100;
  if (bytes.length === 0) { throw new Error("kitty image payload is empty",); }
  if (format === 32) {
    const { width, height, } = options;
    if (
      width === undefined || height === undefined ||
      !Number.isInteger(width,) || width <= 0 ||
      !Number.isInteger(height,) || height <= 0
    ) {
      throw new Error("kitty format 32 requires positive integer width and height",);
    }
  }

  const base64 = Buffer.from(bytes,).toString("base64",);
  const chunks: string[] = [];
  for (let i = 0; i < base64.length; i += KITTY_CHUNK_LIMIT) {
    chunks.push(base64.slice(i, i + KITTY_CHUNK_LIMIT,),);
  }

  const headerParts = [`f=${format}`,];
  if (format === 32) {
    headerParts.push(`s=${options.width}`, `v=${options.height}`,);
  }

  if (options.quiet !== undefined && options.quiet !== 0) {
    headerParts.push(`q=${options.quiet}`,);
  }

  return chunks.map((payload, index,) => {
    const more = index < chunks.length - 1;
    const key = index === 0 ? `${headerParts.join(",",)},` : "";
    return `\x1b_G${key}m=${more ? 1 : 0};${payload}\x1b\\`;
  },);
}

/**
 * Base64-encode `bytes` and split it into iTerm2 OSC 1337 `File=` escapes,
 * chunked so no single escape's payload exceeds {@linkcode ITERM_CHUNK_LIMIT}.
 * The first escape carries the `File=inline=1;size=N` header; iTerm2 continues
 * reading base64 from the following OSC 1337 escapes until `size` bytes have
 * arrived. Each escape is BEL-terminated per the iTerm2 convention.
 * @param bytes - image payload (PNG bytes)
 * @returns one string per escape, in transmit order
 * @throws when the payload is empty
 */
export function encodeItermImage(bytes: Uint8Array,): string[] {
  if (bytes.length === 0) { throw new Error("iterm2 image payload is empty",); }

  const base64 = Buffer.from(bytes,).toString("base64",);
  const chunks: string[] = [];
  for (let i = 0; i < base64.length; i += ITERM_CHUNK_LIMIT) {
    chunks.push(base64.slice(i, i + ITERM_CHUNK_LIMIT,),);
  }

  return chunks.map((payload, index,) => {
    const header = index === 0 ? `File=inline=1;size=${bytes.length}:` : "";
    return `\x1b]1337;${header}${payload}\x07`;
  },);
}

/**
 * The kitty delete-all-graphics escape, used by hosts to clear previously
 * drawn images before a redraw.
 * @returns the raw APC sequence deleting every stored placement
 */
export function deleteAllGraphics(): string {
  return "\x1b_Ga=d,A=1\x1b\\";
}

/**
 * The iTerm2 delete-all-inline-images escape, used by hosts to clear
 * previously drawn images before a redraw on OSC 1337 terminals.
 * @returns the raw OSC 1337 sequence deleting every inline image
 */
export function deleteAllItermImages(): string {
  return "\x1b]1337;File=inline=1;delete=1\x07";
}

/** PNG IHDR dimensions (big-endian uint32 at offsets 16/20), or null when the payload cannot carry them. */
function pngDimensions(bytes: Uint8Array,): { width: number; height: number } | null {
  if (bytes.length < 24) { return null; }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength,);
  const width = view.getUint32(16,);
  const height = view.getUint32(20,);
  if (width === 0 || height === 0) { return null; }
  return { width, height, };
}

/**
 * Encode an inline preview for a detected terminal image protocol.
 * @param protocol - protocol resolved by `resolveTerminalImageProtocol`
 * @param bytes - PNG payload to preview
 * @returns escape lines for kitty-, iTerm2- and sixel-class terminals, `null` when the
 * protocol cannot render inline images (caller shows a text fallback instead)
 */
export function previewForProtocol(
  protocol: TerminalImageProtocol,
  bytes: Uint8Array,
): string[] | null {
  if (protocol === "kitty") {
    return encodeKittyImage(bytes, { format: 100, quiet: 2, },);
  }

  if (protocol === "iterm2") { return encodeItermImage(bytes,); }

  if (protocol === "sixel") {
    const dims = pngDimensions(bytes,);
    if (dims === null) { return null; }
    // Explicit black background: pi-tui's default is the detected terminal
    // background, which is undefined before detection (native encode fails).
    const sequence = encodeSixelNow(Buffer.from(bytes,).toString("base64",), dims.width, dims.height, 0,);
    return sequence === null ? null : [sequence,];
  }

  return null;
}

/**
 * Fit an image's pixel box into terminal cell units.
 * @param pxWidth - image width in pixels
 * @param pxHeight - image height in pixels
 * @param cellWidth - terminal cell width in pixels
 * @param cellHeight - terminal cell height in pixels
 * @returns covering cell counts, each rounded up (min 1)
 * @throws when any dimension is not a positive finite number
 */
export function imageCellBox(
  pxWidth: number,
  pxHeight: number,
  cellWidth: number,
  cellHeight: number,
): { columns: number; rows: number } {
  if (
    !Number.isFinite(cellWidth,) || !Number.isFinite(cellHeight,) ||
    cellWidth <= 0 || cellHeight <= 0 ||
    !Number.isFinite(pxWidth,) || !Number.isFinite(pxHeight,) ||
    pxWidth <= 0 || pxHeight <= 0
  ) {
    throw new Error("image and cell dimensions must be positive finite numbers",);
  }

  return {
    columns: Math.max(1, Math.ceil(pxWidth / cellWidth,),),
    rows: Math.max(1, Math.ceil(pxHeight / cellHeight,),),
  };
}
