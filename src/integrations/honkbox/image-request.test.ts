// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for integrations/honkbox/image-request.ts - the honkbox wire mapping. */

import { describe, expect, test, } from "bun:test";
import { honkboxImageRequestBody, } from "./image-request";

describe("honkboxImageRequestBody", () => {
  test("a request without options serialises exactly as before", () => {
    const body = honkboxImageRequestBody({ prompt: "a cat", n: 1, outputFormat: "png", },);

    expect(body,).toEqual({ prompt: "a cat", n: 1, size: "1024x1024", output_format: "png", },);
    expect(Object.keys(body,).sort(),).toEqual(["n", "output_format", "prompt", "size",],);
  });

  test("forwards the generation options honkbox accepts", () => {
    const body = honkboxImageRequestBody({
      prompt: "a cat",
      n: 2,
      outputFormat: "jpeg",
      negativePrompt: "blurry",
      model: "sd-xl",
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
      model: "sd-xl",
      sampler: "euler_a",
      scheduler: "karras",
      cfg_scale: 7.5,
      steps: 30,
      seed: 42,
      hires_fix: { scale: 2, denoise: 0.6, },
    },);
  });

  test("the scheduler name wins over the scheduler axis", () => {
    const body = honkboxImageRequestBody({
      prompt: "a cat",
      n: 1,
      outputFormat: "png",
      scheduler: "discrete",
      schedulerName: "karras",
    },);

    expect(body.scheduler,).toBe("karras",);
  });

  test("the scheduler axis is forwarded when no name is set", () => {
    const body = honkboxImageRequestBody({
      prompt: "a cat",
      n: 1,
      outputFormat: "png",
      scheduler: "discrete",
    },);

    expect(body.scheduler,).toBe("discrete",);
  });

  test("the size is composed from the requested dimensions", () => {
    const body = honkboxImageRequestBody({
      prompt: "a cat",
      n: 1,
      outputFormat: "png",
      width: 512,
      height: 768,
    },);

    expect(body.size,).toBe("512x768",);
  });

  test("an explicit size wins over the requested dimensions", () => {
    const body = honkboxImageRequestBody({
      prompt: "a cat",
      n: 1,
      outputFormat: "png",
      size: "1024x1024",
      width: 512,
      height: 768,
    },);

    expect(body.size,).toBe("1024x1024",);
  });

  test("a negative seed has no wire form and is omitted", () => {
    const body = honkboxImageRequestBody({ prompt: "a cat", n: 1, outputFormat: "png", seed: -1, },);

    expect("seed" in body,).toBe(false,);
  });

  test("a non-negative seed is forwarded", () => {
    const body = honkboxImageRequestBody({ prompt: "a cat", n: 1, outputFormat: "png", seed: 0, },);

    expect(body.seed,).toBe(0,);
  });

  test("hires is only sent when it is enabled", () => {
    const off = honkboxImageRequestBody({
      prompt: "a cat",
      n: 1,
      outputFormat: "png",
      hrScale: 2,
      denoise: 0.6,
    },);

    const on = honkboxImageRequestBody({
      prompt: "a cat",
      n: 1,
      outputFormat: "png",
      enableHr: true,
    },);

    expect("hires_fix" in off,).toBe(false,);
    expect(on.hires_fix,).toEqual({},);
  });
});
