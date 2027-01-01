// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * honkbox image-request values.
 *
 * The numeric half of the honkbox wire mapping: the finite-value clamp, the
 * requested size and the hires-fix second pass.
 *
 * honkbox renders an edge of at most `MAX_EDGE` (2048 px) and rejects a
 * hires target above it, so a requested size is clamped to that maximum and
 * the hires scale is capped by the base edge — the target the server renders.
 */

import type { ImageGenOptions, } from "../../generation/image-engine";
import { getChildLogger, } from "../../logger";
import { HIRES_SCALE_RANGE, type HonkboxRange, MIN_HIRES_DENOISE, } from "./image-request-catalog";

/** Size honkbox renders when the request carries neither a size nor dimensions. */
const DEFAULT_HONKBOX_SIZE = "1024x1024";

/** Edge honkbox renders when only one numeric dimension is given. */
const DEFAULT_HONKBOX_EDGE = 1024;

/** The longest edge honkbox renders (sd-core `MAX_EDGE`). */
const HONKBOX_MAX_EDGE = 2048;

/** The hires scale honkbox applies when the request carries none. */
const DEFAULT_HIRES_SCALE = 2;

/** The two edges of a requested size. */
interface HonkboxEdges {
  /** The requested width. */
  readonly width: number;
  /** The requested height. */
  readonly height: number;
}

/** The wire size and the longest edge it requests. */
export interface HonkboxSize {
  /** The wire size (`"WxH"`). */
  readonly size: string;
  /** The requested width, capped at the longest edge honkbox renders. */
  readonly width: number;
  /** The requested height, capped at the longest edge honkbox renders. */
  readonly height: number;
  /** The longest edge the size requests. */
  readonly edge: number;
}

/** Hires-fix second pass (honkbox `ImagesHiresFix`). */
export interface HonkboxHiresFixBody {
  /** Upscale factor over the requested size. */
  readonly scale?: number;
  /** Second-pass denoising strength. */
  readonly denoise?: number;
}

/**
 * Structured warning on the honkbox module logger (null before logger init).
 * @param message - the warning message
 * @param fields - the structured fields
 * @returns {void}
 */
export function warn(message: string, fields: Record<string, unknown>,): void {
  getChildLogger("integrations/honkbox",)?.warn(message, fields,);
}

/**
 * Clamp a finite number into an inclusive range.
 * @param value - the requested value
 * @param range - the accepted range
 * @returns the clamped value, or undefined when the value is not finite
 */
export function clampFinite(value: number | undefined, range: HonkboxRange,): number | undefined {
  if (value === undefined || !Number.isFinite(value,)) { return undefined; }
  return Math.min(range.max, Math.max(range.min, value,),);
}

/**
 * Parse an openai-shaped `WxH` size.
 * @param size - the requested size string
 * @returns the edges, or undefined when it is not `WxH` with positive edges
 */
function parseHonkboxSize(size: string,): HonkboxEdges | undefined {
  const match = /^(\d+)[xX](\d+)$/.exec(size.trim(),);
  if (!match) { return undefined; }
  const width = Number(match[1],);
  const height = Number(match[2],);
  if (!Number.isFinite(width,) || !Number.isFinite(height,)) { return undefined; }
  if (width <= 0 || height <= 0) { return undefined; }
  return { width, height, };
}

/**
 * One edge of the requested size.
 * @param edge - the requested edge length
 * @returns the edge, or undefined when it is not a positive integer
 */
function positiveEdge(edge: number | undefined,): number | undefined {
  if (edge === undefined || !Number.isFinite(edge,)) { return undefined; }
  const rounded = Math.round(edge,);
  return rounded > 0 ? rounded : undefined;
}

/**
 * Cap one edge at the longest edge honkbox renders.
 * @param edge - the requested edge length
 * @param field - the option the edge came from
 * @returns the edge honkbox accepts
 */
function capEdge(edge: number, field: string,): number {
  if (edge <= HONKBOX_MAX_EDGE) { return edge; }
  warn("honkbox size edge exceeds the server maximum — the edge is clamped", {
    field,
    edge,
    max_edge: HONKBOX_MAX_EDGE,
  },);

  return HONKBOX_MAX_EDGE;
}

/**
 * Compose the wire size (`"WxH"`): the requested dimensions win, then the
 * openai-shaped size, then honkbox's default square. The numeric dimensions
 * come first because the request route prefers them over `size` and the
 * ComfyUI sibling engine reads `opts.width`/`opts.height`. An edge honkbox
 * would reject (not a positive integer) falls back to the default edge; an
 * edge above honkbox's maximum edge is clamped to it.
 * @param imageOpts - the generation options
 * @returns the wire size, its capped edges and its longest edge
 */
export function honkboxSize(imageOpts: ImageGenOptions,): HonkboxSize {
  const width = positiveEdge(imageOpts.width,);
  const height = positiveEdge(imageOpts.height,);
  if (width !== undefined || height !== undefined) {
    const cappedWidth = capEdge(width ?? DEFAULT_HONKBOX_EDGE, "width",);
    const cappedHeight = capEdge(height ?? DEFAULT_HONKBOX_EDGE, "height",);
    return {
      size: `${cappedWidth}x${cappedHeight}`,
      width: cappedWidth,
      height: cappedHeight,
      edge: Math.max(cappedWidth, cappedHeight,),
    };
  }

  const parsed = imageOpts.size ? parseHonkboxSize(imageOpts.size,) : undefined;
  if (parsed) {
    const cappedWidth = capEdge(parsed.width, "size",);
    const cappedHeight = capEdge(parsed.height, "size",);
    return {
      size: `${cappedWidth}x${cappedHeight}`,
      width: cappedWidth,
      height: cappedHeight,
      edge: Math.max(cappedWidth, cappedHeight,),
    };
  }

  if (imageOpts.size) {
    warn("honkbox size is not WxH — the default size is used", { size: imageOpts.size, },);
  }

  return {
    size: DEFAULT_HONKBOX_SIZE,
    width: DEFAULT_HONKBOX_EDGE,
    height: DEFAULT_HONKBOX_EDGE,
    edge: DEFAULT_HONKBOX_EDGE,
  };
}

/**
 * The hires-fix second pass: the sd-server sibling transport sends the same
 * trio (`enable_hr` + `hr_scale` + `denoising_strength`) as one hires pair.
 *
 * honkbox renders the hires target at the base size times the scale and
 * rejects a target edge above its maximum edge, so the scale is capped by the
 * base edge: a request that would exceed the cap is clamped (or dropped when
 * even the smallest scale does not fit).
 * @param imageOpts - the generation options
 * @param baseEdge - the longest edge of the requested size
 * @returns the hires fix, or undefined when hires is off
 */
export function honkboxHiresFix(
  imageOpts: ImageGenOptions,
  baseEdge: number,
): HonkboxHiresFixBody | undefined {
  if (!imageOpts.enableHr) { return undefined; }

  const maxScale = Math.floor(HONKBOX_MAX_EDGE / baseEdge,);
  if (maxScale < 1) {
    warn("honkbox hires target exceeds the server maximum — the hires fix is dropped", {
      base_edge: baseEdge,
      max_edge: HONKBOX_MAX_EDGE,
    },);

    return undefined;
  }

  const requested = imageOpts.hrScale === undefined
    ? undefined
    : clampFinite(imageOpts.hrScale, HIRES_SCALE_RANGE,);

  if (imageOpts.hrScale !== undefined && requested === undefined) {
    warn("honkbox hires scale is not a finite number — the default scale is used", {
      hr_scale: imageOpts.hrScale,
    },);
  }

  // The scale honkbox applies when the request carries none.
  const effective = requested ?? DEFAULT_HIRES_SCALE;
  const scale = Math.min(effective, maxScale,);
  if (scale !== effective) {
    warn("honkbox hires target exceeds the server maximum — the hires scale is clamped", {
      requested: effective,
      scale,
      base_edge: baseEdge,
      max_edge: HONKBOX_MAX_EDGE,
    },);
  }

  const denoise = clampFinite(imageOpts.denoise, { min: MIN_HIRES_DENOISE, max: 1, },);
  return {
    ...(requested !== undefined || scale !== DEFAULT_HIRES_SCALE ? { scale, } : {}),
    ...(denoise !== undefined ? { denoise, } : {}),
  };
}
