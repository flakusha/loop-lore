// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for integrations/honkbox/image-request.ts - the honkbox wire mapping.
 *
 * The mapping forwards only what honkbox accepts: an sd.cpp sampler/scheduler
 * name, a supported output container and numbers inside the published ranges.
 * A value the server would reject is dropped (or clamped) instead.
 */

import { describe, expect, test, } from "bun:test";
import { honkboxImageRequestBody, honkboxScopedOptions, } from "./image-request";
import {
  CFG_SCALE_RANGE,
  DEFAULT_HONKBOX_OUTPUT_FORMAT,
  HIRES_SCALE_RANGE,
  HONKBOX_OUTPUT_FORMATS,
  HONKBOX_SAMPLERS,
  HONKBOX_SCHEDULERS,
  MIN_HIRES_DENOISE,
  N_RANGE,
  SAMPLER_TRANSLATIONS,
  SCHEDULER_TRANSLATIONS,
  STEPS_RANGE,
} from "./image-request-catalog";

/** The option bag every test starts from. */
const BASE = { prompt: "a cat", n: 1, outputFormat: "png", } as const;

describe("honkboxImageRequestBody", () => {
  test("a request without options serialises exactly as before", () => {
    const body = honkboxImageRequestBody({ ...BASE, },);

    expect(body,).toEqual({ prompt: "a cat", n: 1, size: "1024x1024", output_format: "png", },);
    expect(Object.keys(body,).sort(),).toEqual(["n", "output_format", "prompt", "size",],);
  });

  test("maps the jpg spelling to jpeg", () => {
    const body = honkboxImageRequestBody({ ...BASE, outputFormat: "JPG", },);

    expect(body.output_format,).toBe("jpeg",);
  });

  test("the scoped options stay inside the server limits", () => {
    const scoped = honkboxScopedOptions({
      prompt: "a cat",
      n: 9,
      size: "99999x99999",
      outputFormat: "JPG",
    },);

    expect(scoped.size,).toBe("2048x2048",);
    expect(scoped.width,).toBe(2048,);
    expect(scoped.height,).toBe(2048,);
    expect(scoped.n,).toBe(4,);
    expect(scoped.outputFormat,).toBe("jpeg",);
  });

  test("forwards the generation options honkbox accepts", () => {
    const body = honkboxImageRequestBody({
      ...BASE,
      n: 2,
      outputFormat: "jpeg",
      negativePrompt: "blurry",
      samplerName: "euler_a",
      schedulerName: "karras",
      cfgScale: 7.5,
      steps: 30,
      seed: 42,
      enableHr: true,
      hrScale: 2,
      denoise: 0.6,
    },);

    expect(body,).toEqual({
      prompt: "a cat",
      n: 2,
      size: "1024x1024",
      output_format: "jpeg",
      negative_prompt: "blurry",
      sampler: "euler_a",
      scheduler: "karras",
      cfg_scale: 7.5,
      steps: 30,
      seed: 42,
      hires_fix: { scale: 2, denoise: 0.6, },
    },);
  });

  test("grid axes are forwarded and n is omitted (one count mode)", () => {
    const body = honkboxImageRequestBody({
      ...BASE,
      n: 2,
      gridAxes: [
        { axis: "steps", values: [10, 20,], },
        { axis: "seed", values: [1, 2,], },
      ],
    },);

    expect(body.grid_axes,).toEqual([
      { axis: "steps", values: [10, 20,], },
      { axis: "seed", values: [1, 2,], },
    ],);

    expect("n" in body,).toBe(false,);
  });

  test("a model is dropped - honkbox resolves it against its own catalog", () => {
    const body = honkboxImageRequestBody({ ...BASE, model: "sd-xl", },);

    expect("model" in body,).toBe(false,);
  });

  test("a ComfyUI sampler name is translated to its sd.cpp spelling", () => {
    const body = honkboxImageRequestBody({ ...BASE, samplerName: "euler_ancestral", },);

    expect(body.sampler,).toBe("euler_a",);
  });

  test("a sampler outside the server catalog is dropped", () => {
    const body = honkboxImageRequestBody({ ...BASE, samplerName: "uni_pc", },);

    expect("sampler" in body,).toBe(false,);
  });

  test("the ComfyUI normal schedule is translated to the vendor discrete spelling", () => {
    const body = honkboxImageRequestBody({ ...BASE, scheduler: "normal", },);

    expect(body.scheduler,).toBe("discrete",);
  });

  test("a scheduler outside the server catalog is dropped", () => {
    const body = honkboxImageRequestBody({ ...BASE, schedulerName: "ddim_uniform", },);

    expect("scheduler" in body,).toBe(false,);
  });

  test("the scheduler name wins over the scheduler axis", () => {
    const body = honkboxImageRequestBody({
      ...BASE,
      scheduler: "discrete",
      schedulerName: "karras",
    },);

    expect(body.scheduler,).toBe("karras",);
  });

  test("an unsupported output format falls back to png", () => {
    const body = honkboxImageRequestBody({ ...BASE, outputFormat: "tiff", },);

    expect(body.output_format,).toBe("png",);
  });

  test("an out-of-range cfg scale is clamped into the published range", () => {
    expect(honkboxImageRequestBody({ ...BASE, cfgScale: 99, },).cfg_scale,).toBe(30,);
    expect(honkboxImageRequestBody({ ...BASE, cfgScale: -5, },).cfg_scale,).toBe(1,);
  });

  test("an out-of-range step count is clamped into the published range", () => {
    expect(honkboxImageRequestBody({ ...BASE, steps: 500, },).steps,).toBe(100,);
    expect(honkboxImageRequestBody({ ...BASE, steps: 0, },).steps,).toBe(1,);
  });

  test("a value that is not a finite number is dropped", () => {
    const body = honkboxImageRequestBody({
      ...BASE,
      cfgScale: Number.NaN,
      steps: Number.POSITIVE_INFINITY,
    },);

    expect("cfg_scale" in body,).toBe(false,);
    expect("steps" in body,).toBe(false,);
  });

  test("the requested dimensions win over an explicit size", () => {
    const body = honkboxImageRequestBody({
      ...BASE,
      size: "1024x1024",
      width: 512,
      height: 768,
    },);

    expect(body.size,).toBe("512x768",);
  });

  test("a size without dimensions is forwarded", () => {
    const body = honkboxImageRequestBody({ ...BASE, size: "640x480", },);

    expect(body.size,).toBe("640x480",);
  });

  test("a request without a size renders at the server default", () => {
    const body = honkboxImageRequestBody({ ...BASE, },);

    expect(body.size,).toBe("1024x1024",);
  });

  test("an edge the server would reject falls back to the default edge", () => {
    const body = honkboxImageRequestBody({ ...BASE, width: 0, height: 512, },);

    expect(body.size,).toBe("1024x512",);
  });

  test("a negative seed has no wire form and is omitted", () => {
    const body = honkboxImageRequestBody({ ...BASE, seed: -1, },);

    expect("seed" in body,).toBe(false,);
  });

  test("a non-negative seed is forwarded", () => {
    const body = honkboxImageRequestBody({ ...BASE, seed: 0, },);

    expect(body.seed,).toBe(0,);
  });

  test("hires is only sent when it is enabled", () => {
    const off = honkboxImageRequestBody({ ...BASE, hrScale: 2, denoise: 0.6, },);
    const on = honkboxImageRequestBody({ ...BASE, enableHr: true, },);

    expect("hires_fix" in off,).toBe(false,);
    expect(on.hires_fix,).toEqual({},);
  });

  test("out-of-range hires values are clamped into the published ranges", () => {
    const body = honkboxImageRequestBody({
      ...BASE,
      size: "256x256",
      enableHr: true,
      hrScale: 9,
      denoise: 0,
    },);

    expect(body.hires_fix,).toEqual({ scale: 4, denoise: 0.01, },);
  });

  test("an edge above the server maximum is clamped", () => {
    const body = honkboxImageRequestBody({ ...BASE, size: "99999x99999", },);

    expect(body.size,).toBe("2048x2048",);
  });

  test("an oversized dimension is clamped to the server maximum", () => {
    const body = honkboxImageRequestBody({ ...BASE, width: 99999, },);

    expect(body.size,).toBe("2048x1024",);
  });

  test("the hires scale is capped so the target fits the server maximum", () => {
    const body = honkboxImageRequestBody({ ...BASE, enableHr: true, width: 1024, hrScale: 3, },);

    expect(body.hires_fix,).toEqual({ scale: 2, },);
  });

  test("the default hires scale is sent when it would exceed the server maximum", () => {
    const body = honkboxImageRequestBody({ ...BASE, enableHr: true, width: 1536, },);

    expect(body.hires_fix,).toEqual({ scale: 1, },);
  });
});

describe("honkbox wire catalog", () => {
  test("the published ranges match the clamp boundaries", () => {
    expect(CFG_SCALE_RANGE,).toEqual({ min: 1, max: 30, },);
    expect(STEPS_RANGE,).toEqual({ min: 1, max: 100, },);
    expect(HIRES_SCALE_RANGE,).toEqual({ min: 1, max: 4, },);
    expect(N_RANGE,).toEqual({ min: 1, max: 4, },);
    expect(MIN_HIRES_DENOISE,).toBe(0.01,);
    expect(DEFAULT_HONKBOX_OUTPUT_FORMAT,).toBe("png",);
  });

  test("every translated name exists in the server catalog", () => {
    for (const name of Object.values(SAMPLER_TRANSLATIONS,)) {
      expect(HONKBOX_SAMPLERS[name],).toBe(true,);
    }

    for (const name of Object.values(SCHEDULER_TRANSLATIONS,)) {
      expect(HONKBOX_SCHEDULERS[name],).toBe(true,);
    }

    expect(Object.keys(HONKBOX_OUTPUT_FORMATS,).sort(),).toEqual(["jpeg", "png", "webp",],);
  });
});
