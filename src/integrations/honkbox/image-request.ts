// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * honkbox image-request mapping.
 *
 * Maps the shared `ImageGenOptions` bag onto the honkbox wire body of
 * `POST /v1/images/generations` (honkbox `ImagesGenerationRequest`).
 *
 * honkbox speaks sd.cpp vocabulary and validates the forwarded fields itself:
 * an unknown sampler/scheduler name, an unknown `output_format` and a numeric
 * value outside the published range are all 400s (never clamps). This mapping
 * therefore forwards only values honkbox accepts — a ComfyUI/loop-lore name is
 * translated to its sd.cpp spelling, a name honkbox does not know is DROPPED
 * (honkbox then uses its own default) and a numeric value is clamped into the
 * published range. A value that is not a finite number is dropped. The
 * catalogs live in `./image-request-catalog`.
 */

import type { ImageGenOptions, } from "../../generation/image-engine";
import { getChildLogger, } from "../../logger";
import {
  CFG_SCALE_RANGE,
  DEFAULT_HONKBOX_OUTPUT_FORMAT,
  HIRES_SCALE_RANGE,
  HONKBOX_OUTPUT_FORMATS,
  HONKBOX_SAMPLERS,
  HONKBOX_SCHEDULERS,
  type HonkboxRange,
  MIN_HIRES_DENOISE,
  N_RANGE,
  SAMPLER_TRANSLATIONS,
  SCHEDULER_TRANSLATIONS,
  STEPS_RANGE,
} from "./image-request-catalog";

/** Size honkbox renders when the request carries neither a size nor dimensions. */
const DEFAULT_HONKBOX_SIZE = "1024x1024";

/** Edge honkbox renders when only one numeric dimension is given. */
const DEFAULT_HONKBOX_EDGE = 1024;

/** Wire body of `POST /v1/images/generations` (honkbox `ImagesGenerationRequest`).
 * Every field but the prompt set is optional; an absent option is omitted. */
export interface HonkboxImageRequestBody {
  /** Text prompt (required). */
  readonly prompt: string;
  /** Number of images (1-4). */
  readonly n: number;
  /** Image size as `"WxH"`. */
  readonly size: string;
  /** Output container: `"png"`, `"jpeg"` or `"webp"`. */
  readonly output_format: string;
  /** Negative prompt. */
  readonly negative_prompt?: string;
  /** Sampler name (sd.cpp spelling, e.g. `"euler"`). */
  readonly sampler?: string;
  /** Scheduler name (sd.cpp spelling, e.g. `"karras"`). */
  readonly scheduler?: string;
  /** Classifier-free guidance scale. */
  readonly cfg_scale?: number;
  /** Diffusion steps. */
  readonly steps?: number;
  /** RNG seed base. */
  readonly seed?: number;
  /** Optional hires-fix second pass. */
  readonly hires_fix?: HonkboxHiresFixBody;
}

/** Hires-fix second pass (honkbox `ImagesHiresFix`). */
export interface HonkboxHiresFixBody {
  /** Upscale factor over the requested size. */
  readonly scale?: number;
  /** Second-pass denoising strength. */
  readonly denoise?: number;
}

/** Structured warning on the honkbox module logger (null before logger init).
 * @param message - the warning message
 * @param fields - the structured fields
 * @returns {void}
 */
function warn(message: string, fields: Record<string, unknown>,): void {
  getChildLogger("integrations/honkbox",)?.warn(message, fields,);
}

/** Parse an openai-shaped `WxH` size.
 * @param size - the requested size string
 * @returns the size, or undefined when it is not `WxH` with positive edges
 */
function parseHonkboxSize(size: string,): string | undefined {
  const match = /^(\d+)[xX](\d+)$/.exec(size.trim(),);
  if (!match) { return undefined; }
  const width = Number(match[1],);
  const height = Number(match[2],);
  if (!Number.isFinite(width,) || !Number.isFinite(height,)) { return undefined; }
  if (width <= 0 || height <= 0) { return undefined; }
  return `${width}x${height}`;
}

/** One edge of the requested size.
 * @param edge - the requested edge length
 * @returns the edge, or undefined when it is not a positive integer
 */
function positiveEdge(edge: number | undefined,): number | undefined {
  if (edge === undefined || !Number.isFinite(edge,)) { return undefined; }
  const rounded = Math.round(edge,);
  return rounded > 0 ? rounded : undefined;
}

/** Compose the wire size (`"WxH"`): the requested dimensions win, then the
 * openai-shaped size, then honkbox's default square. The numeric dimensions
 * come first because the request route prefers them over `size` and the
 * ComfyUI sibling engine reads `opts.width`/`opts.height`. An edge honkbox
 * would reject (not a positive integer) falls back to the default edge.
 * @param imageOpts - the generation options
 * @returns the wire size
 */
function honkboxSize(imageOpts: ImageGenOptions,): string {
  const width = positiveEdge(imageOpts.width,);
  const height = positiveEdge(imageOpts.height,);
  if (width !== undefined || height !== undefined) {
    return `${width ?? DEFAULT_HONKBOX_EDGE}x${height ?? DEFAULT_HONKBOX_EDGE}`;
  }

  const parsed = imageOpts.size ? parseHonkboxSize(imageOpts.size,) : undefined;
  if (parsed) { return parsed; }
  if (imageOpts.size) {
    warn("honkbox size is not WxH — the default size is used", { size: imageOpts.size, },);
  }

  return DEFAULT_HONKBOX_SIZE;
}

/** The sampler name honkbox accepts: an sd.cpp spelling. A ComfyUI/loop-lore
 * name is translated; a name outside honkbox's catalog is dropped (honkbox
 * then uses its own default) because the server answers an unknown name with
 * a 400.
 * @param name - the requested sampler name
 * @returns the wire sampler, or undefined when honkbox would reject it
 */
function honkboxSampler(name: string | undefined,): string | undefined {
  const trimmed = name?.trim();
  if (!trimmed) { return undefined; }
  if (Object.hasOwn(HONKBOX_SAMPLERS, trimmed,)) { return trimmed; }
  if (Object.hasOwn(SAMPLER_TRANSLATIONS, trimmed,)) { return SAMPLER_TRANSLATIONS[trimmed]; }

  warn("honkbox sampler is not in the server catalog — the sampler is dropped", {
    sampler: trimmed,
  },);

  return undefined;
}

/** The scheduler name honkbox accepts: an sd.cpp spelling (honkbox's
 * `discrete` is the vendor spelling of ComfyUI's `normal`).
 * @param name - the requested scheduler name
 * @returns the wire scheduler, or undefined when honkbox would reject it
 */
function honkboxScheduler(name: string | undefined,): string | undefined {
  const trimmed = name?.trim();
  if (!trimmed) { return undefined; }
  if (Object.hasOwn(HONKBOX_SCHEDULERS, trimmed,)) { return trimmed; }
  if (Object.hasOwn(SCHEDULER_TRANSLATIONS, trimmed,)) { return SCHEDULER_TRANSLATIONS[trimmed]; }

  warn("honkbox scheduler is not in the server catalog — the scheduler is dropped", {
    scheduler: trimmed,
  },);

  return undefined;
}

/** The output container honkbox accepts (`png` | `jpeg` | `webp`); an
 * unsupported container falls back to the server default.
 * @param outputFormat - the requested container
 * @returns a container honkbox accepts
 */
function honkboxOutputFormat(outputFormat: string,): string {
  const trimmed = outputFormat.trim().toLowerCase();
  if (Object.hasOwn(HONKBOX_OUTPUT_FORMATS, trimmed,)) { return trimmed; }

  warn("honkbox output format is not supported — png is used instead", {
    output_format: outputFormat,
  },);

  return DEFAULT_HONKBOX_OUTPUT_FORMAT;
}

/** Clamp a finite number into an inclusive range.
 * @param value - the requested value
 * @param range - the accepted range
 * @returns the clamped value, or undefined when the value is not finite
 */
function clampFinite(value: number | undefined, range: HonkboxRange,): number | undefined {
  if (value === undefined || !Number.isFinite(value,)) { return undefined; }
  return Math.min(range.max, Math.max(range.min, value,),);
}

/** The step count honkbox accepts: an integer in `[1, 100]`.
 * @param steps - the requested step count
 * @returns the wire step count, or undefined when it is not a finite number
 */
function honkboxSteps(steps: number | undefined,): number | undefined {
  if (steps === undefined || !Number.isFinite(steps,)) { return undefined; }
  return Math.min(STEPS_RANGE.max, Math.max(STEPS_RANGE.min, Math.round(steps,),),);
}

/** The image count honkbox accepts: an integer in `[1, 4]`.
 * @param n - the requested image count
 * @returns the wire image count
 */
function honkboxImageCount(n: number,): number {
  if (!Number.isFinite(n,)) { return N_RANGE.min; }
  return Math.min(N_RANGE.max, Math.max(N_RANGE.min, Math.round(n,),),);
}

/** The seed honkbox accepts: a u64 base. Loop-lore's negative seed is the
 * "random" sentinel of the other engines and has no wire form — honkbox then
 * renders with its fixed server-chosen base, so the loss is logged.
 * @param seed - the requested seed
 * @returns the wire seed, or undefined when it has no wire form
 */
function honkboxSeed(seed: number | undefined,): number | undefined {
  if (seed === undefined) { return undefined; }
  if (!Number.isSafeInteger(seed,)) {
    warn("honkbox seed is not an integer — the seed is dropped", { seed, },);
    return undefined;
  }

  if (seed < 0) {
    warn("honkbox cannot honour a random seed — the render is deterministic", { seed, },);
    return undefined;
  }

  return seed;
}

/** The hires-fix second pass: the sd-server sibling transport sends the same
 * trio (`enable_hr` + `hr_scale` + `denoising_strength`) as one hires pair.
 * @param imageOpts - the generation options
 * @returns the hires fix, or undefined when hires is off
 */
function honkboxHiresFix(imageOpts: ImageGenOptions,): HonkboxHiresFixBody | undefined {
  if (!imageOpts.enableHr) { return undefined; }
  const scale = clampFinite(imageOpts.hrScale, HIRES_SCALE_RANGE,);
  const denoise = clampFinite(imageOpts.denoise, { min: MIN_HIRES_DENOISE, max: 1, },);
  return {
    ...(scale !== undefined ? { scale, } : {}),
    ...(denoise !== undefined ? { denoise, } : {}),
  };
}

/** Build the honkbox image request body from the shared option bag.
 *
 * The request's `model` is NOT forwarded: honkbox resolves `model` against
 * its own live catalog (`GET /v1/models` — the instance's scanned models and
 * operator aliases), which loop-lore cannot know offline, and an unknown name
 * is a 404. The field is dropped so honkbox renders with its own configured
 * default.
 * @param imageOpts - the generation options
 * @returns the wire body; options honkbox would reject are dropped
 */
export function honkboxImageRequestBody(imageOpts: ImageGenOptions,): HonkboxImageRequestBody {
  const sampler = honkboxSampler(imageOpts.samplerName,);
  const scheduler = honkboxScheduler(imageOpts.schedulerName ?? imageOpts.scheduler,);
  const seed = honkboxSeed(imageOpts.seed,);
  const hiresFix = honkboxHiresFix(imageOpts,);
  const cfgScale = clampFinite(imageOpts.cfgScale, CFG_SCALE_RANGE,);
  const steps = honkboxSteps(imageOpts.steps,);

  if (imageOpts.model) {
    warn("honkbox model is not forwarded — honkbox renders with its configured default", {
      model: imageOpts.model,
    },);
  }

  return {
    prompt: imageOpts.prompt,
    n: honkboxImageCount(imageOpts.n,),
    size: honkboxSize(imageOpts,),
    output_format: honkboxOutputFormat(imageOpts.outputFormat,),
    ...(imageOpts.negativePrompt ? { negative_prompt: imageOpts.negativePrompt, } : {}),
    ...(sampler ? { sampler, } : {}),
    ...(scheduler ? { scheduler, } : {}),
    ...(cfgScale !== undefined ? { cfg_scale: cfgScale, } : {}),
    ...(steps !== undefined ? { steps, } : {}),
    ...(seed !== undefined ? { seed, } : {}),
    ...(hiresFix ? { hires_fix: hiresFix, } : {}),
  };
}
