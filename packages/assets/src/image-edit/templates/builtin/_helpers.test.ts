// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Direct behavioural tests for the shared ComfyUI node builders.
// RESOURCE CONTRACT (parallel-safe): pure in-memory object builders — no DB,
// no network, no fs, no env mutation, no shared mutable state.

import { describe, expect, test, } from "bun:test";
import {
  checkpointNode,
  decodeAndSave,
  ksamplerNode,
  loadImageNode,
  promptNodes,
  resolveSeed,
} from "./_helpers";

describe("resolveSeed", () => {
  test("sentinel -1 and absent seed randomise within 32-bit-safe integer bounds", () => {
    for (const value of [-1, undefined,]) {
      const seed = resolveSeed(value,);
      expect(typeof seed,).toBe("number",);
      expect(Number.isInteger(seed,),).toBe(true,);
      expect(seed,).toBeGreaterThanOrEqual(0,);
      expect(seed,).toBeLessThan(2 ** 53,);
    }
  });

  test("explicit seeds are returned verbatim", () => {
    expect(resolveSeed(0,),).toBe(0,);
    expect(resolveSeed(12345,),).toBe(12345,);
    expect(resolveSeed(2 ** 53,),).toBe(2 ** 53,);
    expect(resolveSeed(-2,),).toBe(-2,);
  });
});

describe("checkpointNode", () => {
  test("builds the default CheckpointLoaderSimple node", () => {
    expect(checkpointNode(),).toEqual({
      "1": {
        inputs: { ckpt_name: "model.safetensors", },
        class_type: "CheckpointLoaderSimple",
        _meta: { title: "Load Checkpoint", },
      },
    },);
  });
});

describe("promptNodes", () => {
  test("builds positive and negative CLIPTextEncode nodes with default clip ref", () => {
    expect(promptNodes({ prompt: "a fox", negative_prompt: "blurry", },),).toEqual({
      "2": {
        inputs: { text: "a fox", clip: ["1", 1,], },
        class_type: "CLIPTextEncode",
        _meta: { title: "Positive Prompt", },
      },
      "3": {
        inputs: { text: "blurry", clip: ["1", 1,], },
        class_type: "CLIPTextEncode",
        _meta: { title: "Negative Prompt", },
      },
    },);
  });

  test("defaults missing prompts to empty strings and honours a custom clip ref", () => {
    expect(promptNodes({}, ["7", 0,],),).toEqual({
      "2": {
        inputs: { text: "", clip: ["7", 0,], },
        class_type: "CLIPTextEncode",
        _meta: { title: "Positive Prompt", },
      },
      "3": {
        inputs: { text: "", clip: ["7", 0,], },
        class_type: "CLIPTextEncode",
        _meta: { title: "Negative Prompt", },
      },
    },);
  });
});

describe("ksamplerNode", () => {
  const opts = {
    positive: ["2", 0,] as [string, number,],
    negative: ["3", 0,] as [string, number,],
    latent: ["4", 0,] as [string, number,],
    model: ["1", 0,] as [string, number,],
  };

  test("uses default id, steps, cfg, sampler, scheduler and denoise", () => {
    expect(ksamplerNode({}, 42, opts,),).toEqual({
      "5": {
        inputs: {
          seed: 42,
          steps: 20,
          cfg: 7,
          sampler_name: "euler",
          scheduler: "simple",
          denoise: 1,
          model: ["1", 0,],
          positive: ["2", 0,],
          negative: ["3", 0,],
          latent_image: ["4", 0,],
        },
        class_type: "KSampler",
        _meta: { title: "KSampler", },
      },
    },);
  });

  test("params override defaults and opts win over params", () => {
    expect(ksamplerNode(
      { steps: 30, cfg_scale: 8.5, sampler: "dpmpp_2m", scheduler: "karras", },
      99,
      { ...opts, id: "9", sampler: "uni_pc", scheduler: "simple", denoise: 0.7, },
    ),).toEqual({
      "9": {
        inputs: {
          seed: 99,
          steps: 30,
          cfg: 8.5,
          sampler_name: "uni_pc",
          scheduler: "simple",
          denoise: 0.7,
          model: ["1", 0,],
          positive: ["2", 0,],
          negative: ["3", 0,],
          latent_image: ["4", 0,],
        },
        class_type: "KSampler",
        _meta: { title: "KSampler", },
      },
    },);
  });
});

describe("decodeAndSave", () => {
  test("derives consecutive decode/save ids with default vae ref and prefix", () => {
    expect(decodeAndSave("5",),).toEqual({
      "6": {
        inputs: { samples: ["5", 0,], vae: ["1", 2,], },
        class_type: "VAEDecode",
        _meta: { title: "VAE Decode", },
      },
      "7": {
        inputs: { filename_prefix: "loop-lore", images: ["6", 0,], },
        class_type: "SaveImage",
        _meta: { title: "Save Image", },
      },
    },);
  });

  test("honours custom sampler id, vae ref and filename prefix", () => {
    expect(decodeAndSave("10", ["9", 1,], "shot",),).toEqual({
      "11": {
        inputs: { samples: ["10", 0,], vae: ["9", 1,], },
        class_type: "VAEDecode",
        _meta: { title: "VAE Decode", },
      },
      "12": {
        inputs: { filename_prefix: "shot", images: ["11", 0,], },
        class_type: "SaveImage",
        _meta: { title: "Save Image", },
      },
    },);
  });
});

describe("loadImageNode", () => {
  test("uses default title and param name", () => {
    expect(loadImageNode("4", "image", { image: "input.png", },),).toEqual({
      "4": {
        inputs: { image: "input.png", },
        class_type: "LoadImage",
        _meta: { title: "Load Image", },
      },
    },);
  });

  test("honours custom title and missing param defaults to empty string", () => {
    expect(loadImageNode("8", "init_image", {}, "Init Image",),).toEqual({
      "8": {
        inputs: { image: "", },
        class_type: "LoadImage",
        _meta: { title: "Init Image", },
      },
    },);
  });
});
