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
import {
  CFG_SCALE_RANGE,
  DEFAULT_HONKBOX_OUTPUT_FORMAT,
  HONKBOX_OUTPUT_FORMATS,
  HONKBOX_SAMPLERS,
  HONKBOX_SCHEDULERS,
  N_RANGE,
  SAMPLER_TRANSLATIONS,
  SCHEDULER_TRANSLATIONS,
  STEPS_RANGE,
} from "./image-request-catalog";
import {
  clampFinite,
  honkboxHiresFix,
  type HonkboxHiresFixBody,
  honkboxSize,
  warn,
} from "./image-request-values";

export type { HonkboxHiresFixBody, } from "./image-request-values";

/** Wire body of `POST /v1/images/generations` (honkbox `ImagesGenerationRequest`).
 * Every field but the prompt set is optional; an absent option is omitted. */
export interface HonkboxImageRequestBody {
  /** Text prompt (required). */
  readonly prompt: string;
  /** Number of images (1-4); omitted in grid-sweep mode. */
  readonly n?: number;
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
  /** Grid-sweep axes; cannot be combined with `n` (honkbox rejects both). */
  readonly grid_axes?: readonly { readonly axis: string; readonly values: readonly (string | number)[] }[];
  /** ControlNet model slug (honkbox-side ControlNet triple). Omitted unless a
   * control image and a valid strength are also supplied. */
  readonly controlnet_slug?: string;
  /** Base64-encoded control PNG (no data-URI prefix). */
  readonly control_image?: string;
  /** ControlNet conditioning strength in (0, 1]. */
  readonly controlnet_strength?: number;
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

/** The output container honkbox accepts (`png` | `jpeg` | `webp`); `jpg` is
 * the vendor spelling of `jpeg` (the openai-compatible engine maps it the
 * same way) and an unsupported container falls back to the server default.
 * @param outputFormat - the requested container
 * @returns a container honkbox accepts
 */
function honkboxOutputFormat(outputFormat: string,): string {
  const trimmed = outputFormat.trim().toLowerCase();
  const mapped = trimmed === "jpg" ? "jpeg" : trimmed;
  if (Object.hasOwn(HONKBOX_OUTPUT_FORMATS, mapped,)) { return mapped; }

  warn("honkbox output format is not supported — png is used instead", {
    output_format: outputFormat,
  },);

  return DEFAULT_HONKBOX_OUTPUT_FORMAT;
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
  const size = honkboxSize(imageOpts,);
  const hiresFix = honkboxHiresFix(imageOpts, size.edge,);
  const cfgScale = clampFinite(imageOpts.cfgScale, CFG_SCALE_RANGE,);
  const steps = honkboxSteps(imageOpts.steps,);

  if (imageOpts.model) {
    warn("honkbox model is not forwarded — honkbox renders with its configured default", {
      model: imageOpts.model,
    },);
  }

  const gridAxes = imageOpts.gridAxes?.length
    ? imageOpts.gridAxes.map((axis,) => ({ axis: axis.axis, values: [...axis.values,] as number[], }))
    : undefined;

  const controlnetSlug = imageOpts.controlnetSlug?.trim();
  const controlImage = imageOpts.controlImage?.trim();
  const strength = imageOpts.controlnetStrength;
  const controlnetOk = !!controlnetSlug && !!controlImage &&
    typeof strength === "number" && strength > 0 && strength <= 1;

  return {
    prompt: imageOpts.prompt,
    ...(gridAxes ? { grid_axes: gridAxes, } : { n: honkboxImageCount(imageOpts.n,), }),
    size: size.size,
    output_format: honkboxOutputFormat(imageOpts.outputFormat,),
    ...(imageOpts.negativePrompt ? { negative_prompt: imageOpts.negativePrompt, } : {}),
    ...(sampler ? { sampler, } : {}),
    ...(scheduler ? { scheduler, } : {}),
    ...(cfgScale !== undefined ? { cfg_scale: cfgScale, } : {}),
    ...(steps !== undefined ? { steps, } : {}),
    ...(seed !== undefined ? { seed, } : {}),
    ...(hiresFix ? { hires_fix: hiresFix, } : {}),
    ...(controlnetOk
      ? {
        controlnet_slug: controlnetSlug,
        control_image: controlImage,
        controlnet_strength: strength,
      }
      : {}),
  };
}

/**
 * The generation options the honkbox wire accepts: the size is capped at the
 * longest edge honkbox renders, the image count is clamped to the published
 * range and the container is one honkbox accepts. The shared
 * openai-compatible engine does not know the honkbox limits, so the
 * honkbox-scoped path applies them before the request leaves.
 * @param imageOpts - the generation options
 * @returns the honkbox-scoped options
 */
export function honkboxScopedOptions(imageOpts: ImageGenOptions,): ImageGenOptions {
  const scoped = honkboxSize(imageOpts,);
  return {
    ...imageOpts,
    size: scoped.size,
    width: scoped.width,
    height: scoped.height,
    n: honkboxImageCount(imageOpts.n,),
    outputFormat: honkboxOutputFormat(imageOpts.outputFormat,),
  };
}
