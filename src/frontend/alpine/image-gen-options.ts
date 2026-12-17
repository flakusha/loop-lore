// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * In-chat image generation options.
 *
 * Field names mirror the request surface `POST /api/v1/generation/image`
 * already accepts (`src/generation/image-gen-body.ts` validates the numerics).
 * This module only assembles the body: the server remains the enforcement
 * point, so the clamps here are UX hints, never a security boundary.
 */

/** Numeric option as x-model.number writes it: a number, "" when cleared, or null. */
export type ImageGenNumericOption = number | "" | null;

/** Accepted option fields, named exactly as the route body. */
export interface ImageGenOptions {
  /** OpenAI-shaped "WIDTHxHEIGHT"; used only when no numeric dimension is set. */
  size: string;
  width: ImageGenNumericOption;
  height: ImageGenNumericOption;
  steps: ImageGenNumericOption;
  cfgScale: ImageGenNumericOption;
  seed: ImageGenNumericOption;
  sampler_name: string;
  scheduler: string;
  negative_prompt: string;
  n: ImageGenNumericOption;
  output_format: string;
}

/** Alpine slice: the sheet state spread beside the chat actions. */
export interface ImageGenOptionsState {
  _imageGenOptions: ImageGenOptions;
  _imageGenOptionsOpen: boolean;
  toggleImageGenOptions(): void;
  clearImageGenOptions(): void;
  initImageGenOptions(): void;
}

/** Neutral starting point: every field empty, `n` at the server default. */
export const IMAGE_GEN_OPTION_DEFAULTS: ImageGenOptions = {
  size: "",
  width: null,
  height: null,
  steps: null,
  cfgScale: null,
  seed: null,
  sampler_name: "",
  scheduler: "",
  negative_prompt: "",
  n: 1,
  output_format: "",
};

const N_MIN = 1;
const N_MAX = 4;

function finiteNumber(value: ImageGenNumericOption | undefined,): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value,)) { return undefined; }
  return value;
}

function positiveInteger(value: ImageGenNumericOption | undefined,): number | undefined {
  const num = finiteNumber(value,);
  if (num === undefined || num <= 0) { return undefined; }
  return Math.trunc(num,);
}

function positiveNumber(value: ImageGenNumericOption | undefined,): number | undefined {
  const num = finiteNumber(value,);
  if (num === undefined || num <= 0) { return undefined; }
  return num;
}

function finiteInteger(value: ImageGenNumericOption | undefined,): number | undefined {
  const num = finiteNumber(value,);
  return num === undefined ? undefined : Math.trunc(num,);
}

function nonEmpty(value: string | null | undefined,): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Assemble the option fields for a generation request.
 * Empty/default fields are omitted rather than sent as empty strings, so the
 * backend's own defaults apply; `n` is clamped to 1..4 as a UX hint.
 * @param options - Selected options (any subset)
 * @returns The request fields to merge into the body
 */
export function buildImageGenOptionsBody(options: Partial<ImageGenOptions>,): Record<string, number | string> {
  const body: Record<string, number | string> = {};

  // resolveDimensions prefers numeric dimensions; `size` is only the fallback.
  const width = positiveInteger(options.width,);
  const height = positiveInteger(options.height,);
  if (width !== undefined) { body.width = width; }
  if (height !== undefined) { body.height = height; }
  if (width === undefined && height === undefined) {
    const size = nonEmpty(options.size,);
    if (size !== undefined) { body.size = size; }
  }

  const steps = positiveInteger(options.steps,);
  if (steps !== undefined) { body.steps = steps; }
  const cfgScale = positiveNumber(options.cfgScale,);
  if (cfgScale !== undefined) { body.cfgScale = cfgScale; }
  const seed = finiteInteger(options.seed,);
  if (seed !== undefined) { body.seed = seed; }

  const sampler = nonEmpty(options.sampler_name,);
  if (sampler !== undefined) { body.sampler_name = sampler; }
  const scheduler = nonEmpty(options.scheduler,);
  if (scheduler !== undefined) { body.scheduler = scheduler; }
  const negative = nonEmpty(options.negative_prompt,);
  if (negative !== undefined) { body.negative_prompt = negative; }

  const n = positiveInteger(options.n,);
  if (n !== undefined && n > N_MIN) { body.n = Math.min(n, N_MAX,); }

  const format = nonEmpty(options.output_format,);
  if (format !== undefined) { body.output_format = format.toLowerCase(); }

  return body;
}

/**
 * Merge the selected options into an existing generation body
 * (`{chatId, messageId, prompt}` for the message image action).
 * @param body - Base request body
 * @param options - Selected options (any subset)
 * @returns The base body plus the non-default option fields
 */
export function mergeImageGenOptions<T extends Record<string, unknown>,>(
  body: T,
  options: Partial<ImageGenOptions>,
): T & Record<string, number | string> {
  return { ...body, ...buildImageGenOptionsBody(options,), };
}

interface ImageGenOptionsCarrier {
  _imageGenOptions?: Partial<ImageGenOptions>;
}

function carriesImageGenOptions(ctx: object,): ctx is ImageGenOptionsCarrier {
  return "_imageGenOptions" in ctx;
}

/**
 * Read the options sheet off a component that spread this slice (chatState does).
 * @param ctx - Any component state that may carry the slice
 * @returns The selected options, or undefined when the slice is absent
 */
export function imageGenOptionsFrom(ctx: object,): Partial<ImageGenOptions> | undefined {
  return carriesImageGenOptions(ctx,) ? ctx._imageGenOptions : undefined;
}

export const imageGenOptions: ImageGenOptionsState & ThisType<ImageGenOptionsState> = {
  _imageGenOptions: { ...IMAGE_GEN_OPTION_DEFAULTS, },
  _imageGenOptionsOpen: false,

  toggleImageGenOptions() {
    this._imageGenOptionsOpen = !this._imageGenOptionsOpen;
  },

  clearImageGenOptions() {
    this._imageGenOptions = { ...IMAGE_GEN_OPTION_DEFAULTS, };
  },

  /** Claim a per-component options object; spreads share one reference otherwise. */
  initImageGenOptions() {
    this.clearImageGenOptions();
  },
};
