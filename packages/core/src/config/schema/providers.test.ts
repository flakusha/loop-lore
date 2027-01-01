// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Direct behavioural tests for isComfyUIModelName.
// RESOURCE CONTRACT (parallel-safe): pure string checks over constant tables —
// no DB, no fs, no env mutation, no shared mutable state.

import { describe, expect, test, } from "bun:test";
import { COMFYUI_MODEL_EXTENSIONS, isComfyUIModelName, } from "./providers";

const ALL_EXTENSIONS = [".safetensors", ".gguf", ".sft", ".ckpt", ".pt", ".bin", ".pth",] as const;

describe("isComfyUIModelName", () => {
  test("requires a dot after the first character", () => {
    for (const name of ["", "safetensors", ".safetensors", "model.", "folder.with.dot/model",] as const) {
      expect(isComfyUIModelName("diffusion", name,),).toBe(false,);
    }
  });

  test("clip accepts only its three extensions, case-insensitively", () => {
    expect(COMFYUI_MODEL_EXTENSIONS.clip,).toEqual([".safetensors", ".gguf", ".sft",],);
    for (const name of ["model.safetensors", "model.GGUF", "clip.SFT",] as const) {
      expect(isComfyUIModelName("clip", name,),).toBe(true,);
    }

    for (const name of ["model.ckpt", "model.pt", "model.bin", "model.pth", "model.onnx",] as const) {
      expect(isComfyUIModelName("clip", name,),).toBe(false,);
    }
  });

  test("diffusion and other full-extension roles accept all seven extensions", () => {
    for (const role of ["diffusion", "vae", "checkpoint", "clip_vision", "loras",] as const) {
      expect(COMFYUI_MODEL_EXTENSIONS[role],).toEqual(ALL_EXTENSIONS,);
      for (const ext of ALL_EXTENSIONS) {
        expect(isComfyUIModelName(role, `model${ext}`,),).toBe(true,);
        expect(isComfyUIModelName(role, `model${ext.toUpperCase()}`,),).toBe(true,);
      }

      expect(isComfyUIModelName(role, "model.onnx",),).toBe(false,);
      expect(isComfyUIModelName(role, "model.json",),).toBe(false,);
    }
  });

  test("uses the last extension segment and ignores unknown extensions", () => {
    expect(isComfyUIModelName("diffusion", "my.model.v1.safetensors",),).toBe(true,);
    expect(isComfyUIModelName("diffusion", "model.safetensors.bak",),).toBe(false,);
    expect(isComfyUIModelName("clip", "clip.gguf.txt",),).toBe(false,);
  });
});
