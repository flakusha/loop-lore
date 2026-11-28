// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * honkbox image-request mapping.
 *
 * Maps the shared `ImageGenOptions` bag onto the honkbox wire body of
 * `POST /v1/images/generations` (honkbox `ImagesGenerationRequest`). An
 * option the bag does not carry is omitted entirely, so a request without
 * extra options serialises exactly as it did before the mapping existed.
 *
 * The mapping never translates or clamps a caller's value: honkbox
 * validates the forwarded fields itself (an unknown sampler or scheduler is
 * a 400 that names the accepted values).
 */

import type { ImageGenOptions, } from "../../generation/image-engine";

/** Size honkbox renders when the request carries neither a size nor dimensions. */
const DEFAULT_HONKBOX_SIZE = "1024x1024";

/** Wire body of `POST /v1/images/generations` (honkbox `ImagesGenerationRequest`).
 * Every field but the prompt set is optional; an absent option is omitted. */
export interface HonkboxImageRequestBody {
  /** Text prompt (required). */
  readonly prompt: string;
  /** Number of images (1-4; honkbox clamps above 4 with a warn). */
  readonly n: number;
  /** Image size as `"WxH"`. */
  readonly size: string;
  /** Output container: `"png"`, `"jpeg"` or `"webp"`. */
  readonly output_format: string;
  /** Negative prompt. */
  readonly negative_prompt?: string;
  /** Model id (alias or registry slug) from the SD catalog. */
  readonly model?: string;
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

/** Compose the wire size (`"WxH"`): the explicit size wins, else the
 * requested dimensions, else honkbox's default square.
 * @param imageOpts - the generation options
 * @returns the wire size
 */
function honkboxSize(imageOpts: ImageGenOptions,): string {
  if (imageOpts.size) { return imageOpts.size; }
  const { width, height, } = imageOpts;
  if (width !== undefined && height !== undefined) { return `${width}x${height}`; }
  return DEFAULT_HONKBOX_SIZE;
}

/** The seed honkbox accepts: a u64 base. Loop-lore's negative seed is the
 * "random" sentinel of the other engines and has no wire form (an omitted
 * seed is honkbox's fixed deterministic base).
 * @param seed - the requested seed
 * @returns the wire seed, or undefined when it has no wire form
 */
function honkboxSeed(seed: number | undefined,): number | undefined {
  if (seed === undefined || !Number.isSafeInteger(seed,) || seed < 0) { return undefined; }
  return seed;
}

/** The hires-fix second pass: the sd-server sibling transport sends the same
 * trio (`enable_hr` + `hr_scale` + `denoising_strength`) as one hires pair.
 * @param imageOpts - the generation options
 * @returns the hires fix, or undefined when hires is off
 */
function honkboxHiresFix(imageOpts: ImageGenOptions,): HonkboxHiresFixBody | undefined {
  if (!imageOpts.enableHr) { return undefined; }
  const { hrScale, denoise, } = imageOpts;
  return {
    ...(hrScale !== undefined ? { scale: hrScale, } : {}),
    ...(denoise !== undefined ? { denoise, } : {}),
  };
}

/** Build the honkbox image request body from the shared option bag.
 * @param imageOpts - the generation options
 * @returns the wire body; options the bag does not carry are omitted
 */
export function honkboxImageRequestBody(imageOpts: ImageGenOptions,): HonkboxImageRequestBody {
  const scheduler = imageOpts.schedulerName ?? imageOpts.scheduler;
  const seed = honkboxSeed(imageOpts.seed,);
  const hiresFix = honkboxHiresFix(imageOpts,);
  return {
    prompt: imageOpts.prompt,
    n: imageOpts.n,
    size: honkboxSize(imageOpts,),
    output_format: imageOpts.outputFormat,
    ...(imageOpts.negativePrompt ? { negative_prompt: imageOpts.negativePrompt, } : {}),
    ...(imageOpts.model ? { model: imageOpts.model, } : {}),
    ...(imageOpts.samplerName ? { sampler: imageOpts.samplerName, } : {}),
    ...(scheduler ? { scheduler, } : {}),
    ...(imageOpts.cfgScale !== undefined ? { cfg_scale: imageOpts.cfgScale, } : {}),
    ...(imageOpts.steps !== undefined ? { steps: imageOpts.steps, } : {}),
    ...(seed !== undefined ? { seed, } : {}),
    ...(hiresFix ? { hires_fix: hiresFix, } : {}),
  };
}
