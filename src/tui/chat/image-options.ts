// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/image` option validation for the TUI.
 *
 * Token parsing itself is shared with the Web sheet via `parseImageGenFlags`
 * (`src/tui/chat/api.ts`); this module layers the route's numeric contract on
 * top (`src/generation/image-gen-body.ts`) so an out-of-range value is
 * rejected with a message before any request leaves the TUI — the server
 * would answer 400 anyway, but only after auth and the quota gate.
 * @module tui/chat/image-options
 */

import type { ImageGenNumericOption, } from "../../frontend/alpine/image-gen-options";
import { type ImageGenCommandOptions, parseImageGenFlags, } from "./api";

/** Option shape the TUI `/image` command can express, incl. img2img init. */
export type ImageCommandOptions = ImageGenCommandOptions;

/** Result of validating `/image <prompt> [--flag value ...]`. */
export interface ParsedImageCommand {
  prompt: string;
  options: ImageCommandOptions;
  /** Unknown flags, unparsable numerics and out-of-range values; never dropped. */
  invalidFlags: string[];
}

function numeric(value: ImageGenNumericOption | undefined,): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/** Server contract: dimensions are positive multiples of 32. */
const DIM_MIN = 32;

function isDimension(value: number,): boolean {
  return Number.isInteger(value,) && value >= DIM_MIN && value % DIM_MIN === 0;
}

/**
 * Parse and validate `/image` flags against the route's numeric contract.
 * @param input - text after `/image `
 * @returns the prompt, validated options, and one entry per rejected flag
 */
export function parseImageOptions(input: string,): ParsedImageCommand {
  const parsed = parseImageGenFlags(input,);
  const options = parsed.options as ImageCommandOptions;
  const invalidFlags = [...parsed.invalidFlags,];

  const width = numeric(options.width,);
  if (options.width !== undefined && (width === undefined || !isDimension(width,))) {
    invalidFlags.push(`--width ${width} (must be a multiple of 32, at least 32)`,);
    delete options.width;
  }

  const height = numeric(options.height,);
  if (options.height !== undefined && (height === undefined || !isDimension(height,))) {
    invalidFlags.push(`--height ${height} (must be a multiple of 32, at least 32)`,);
    delete options.height;
  }

  const size = options.size?.trim();
  if (size !== undefined) {
    const match = /^(\d+)[xX](\d+)$/.exec(size,);
    if (match === null || !isDimension(Number(match[1],),) || !isDimension(Number(match[2],),)) {
      invalidFlags.push(`--size ${size} (expected WIDTHxHEIGHT, each a multiple of 32)`,);
      delete options.size;
    }
  }

  const steps = numeric(options.steps,);
  if (options.steps !== undefined && (steps === undefined || !Number.isInteger(steps,) || steps <= 0)) {
    invalidFlags.push(`--steps ${steps} (must be a positive integer)`,);
    delete options.steps;
  }

  const cfgScale = numeric(options.cfgScale,);
  if (options.cfgScale !== undefined && (cfgScale === undefined || !Number.isFinite(cfgScale,) || cfgScale <= 0)) {
    invalidFlags.push(`--cfg ${cfgScale} (must be a positive number)`,);
    delete options.cfgScale;
  }

  const seed = numeric(options.seed,);
  if (options.seed !== undefined && (seed === undefined || !Number.isInteger(seed,))) {
    invalidFlags.push(`--seed ${seed} (must be an integer)`,);
    delete options.seed;
  }

  const n = numeric(options.n,);
  if (options.n !== undefined && (n === undefined || !Number.isInteger(n,) || n < 1 || n > 4)) {
    invalidFlags.push(`--n ${n} (must be 1..4)`,);
    delete options.n;
  }

  const initImage = options.init_image?.trim();
  if (options.init_image !== undefined && !initImage) {
    invalidFlags.push("--init-image (an asset id is required)",);
    delete options.init_image;
  } else if (initImage !== undefined) {
    options.init_image = initImage;
  }

  return { prompt: parsed.prompt, options, invalidFlags, };
}
