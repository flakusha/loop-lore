// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  BROWSER_MODEL_CATALOG,
  buildLocalInferenceManifest,
  ELIGIBLE_LOCAL_TASKS,
  isEligibleLocalTask,
  isLocalOnlyLevel,
  isModelDownloadable,
  isWllamaEngine,
  resolveSourceSelection,
} from "./manifest";

describe("local inference manifest", () => {
  test("eligible tasks cover only auxiliary work, never main generation", () => {
    expect([...ELIGIBLE_LOCAL_TASKS,],).toEqual(["prompt-improve", "prompt-analyze",],);
    expect(isEligibleLocalTask("prompt-improve",),).toBe(true,);
    expect(isEligibleLocalTask("generate",),).toBe(false,);
    expect(isEligibleLocalTask("",),).toBe(false,);
  });

  test("spellcheck runs locally without a model download", () => {
    expect(isLocalOnlyLevel("spellcheck",),).toBe(true,);
    expect(isLocalOnlyLevel("creative",),).toBe(false,);
    expect(isLocalOnlyLevel("style-chat",),).toBe(false,);
  });

  test("manifest lists per-file downloads with direct URLs", () => {
    const manifest = buildLocalInferenceManifest();
    expect(manifest.version,).toBe(1,);
    expect(manifest.eligibleTasks,).toEqual(["prompt-improve", "prompt-analyze",],);
    expect(manifest.models.length,).toBeGreaterThan(0,);
    for (const model of BROWSER_MODEL_CATALOG) {
      if (!isWllamaEngine(model.engine,)) {
        expect(model.files.length,).toBeGreaterThan(0,);
      }

      for (const file of model.files) {
        expect(file.name.length,).toBeGreaterThan(0,);
        expect(file.url.startsWith("https://",),).toBe(true,);
        if (file.sizeBytes !== undefined) {
          expect(Number.isSafeInteger(file.sizeBytes,),).toBe(true,);
          expect(file.sizeBytes,).toBeGreaterThan(0,);
        }

        if (file.sha256 !== undefined) {
          expect(/^[0-9a-f]{64}$/.test(file.sha256,),).toBe(true,);
        }
      }
    }
  });

  test("absent policy allows every catalog model", () => {
    for (const model of BROWSER_MODEL_CATALOG) {
      expect(isModelDownloadable(model.id,),).toBe(true,);
    }

    expect(buildLocalInferenceManifest().models.length,).toBe(BROWSER_MODEL_CATALOG.length,);
  });

  test("admin default deny blocks all models", () => {
    const policy = { allowDownloads: false, };
    for (const model of BROWSER_MODEL_CATALOG) {
      expect(isModelDownloadable(model.id, policy,),).toBe(false,);
    }

    expect(buildLocalInferenceManifest(policy,).models,).toEqual([],);
  });

  test("per-model config wins over the admin default either way", () => {
    const first = BROWSER_MODEL_CATALOG[0];
    const second = BROWSER_MODEL_CATALOG[1];
    if (!first || !second) { throw new Error("policy test needs two catalog models",); }
    const restIds = BROWSER_MODEL_CATALOG.map((model,) => model.id).filter((id,) => id !== first.id);
    const denyOne = { models: { [first.id]: { allowDownload: false, }, }, };
    expect(isModelDownloadable(first.id, denyOne,),).toBe(false,);
    expect(isModelDownloadable(second.id, denyOne,),).toBe(true,);
    expect(buildLocalInferenceManifest(denyOne,).models.map((model,) => model.id),).toEqual(restIds,);
    const allowOne = { allowDownloads: false, models: { [second.id]: { allowDownload: true, }, }, };
    expect(isModelDownloadable(first.id, allowOne,),).toBe(false,);
    expect(isModelDownloadable(second.id, allowOne,),).toBe(true,);
    expect(buildLocalInferenceManifest(allowOne,).models.map((model,) => model.id),).toEqual([
      second.id,
    ],);
  });

  test("unknown model ids in policy are ignored", () => {
    const policy = { models: { "no-such-model": { allowDownload: false, }, }, };
    expect(buildLocalInferenceManifest(policy,).models.length,).toBe(BROWSER_MODEL_CATALOG.length,);
  });

  test("isWllamaEngine splits wllama GGUF entries from transformers.js ones", () => {
    expect(isWllamaEngine("wllama-webgpu",),).toBe(true,);
    expect(isWllamaEngine("wllama-wasm",),).toBe(true,);
    expect(isWllamaEngine("transformers-webgpu",),).toBe(false,);
    expect(isWllamaEngine("transformers-wasm",),).toBe(false,);
    expect(isWllamaEngine("",),).toBe(false,);
  });

  test("wllama entries carry a GGUF source; transformers.js entries carry none", () => {
    for (const model of BROWSER_MODEL_CATALOG) {
      if (isWllamaEngine(model.engine,)) {
        expect(model.gguf?.repo.length,).toBeGreaterThan(0,);
        expect(model.gguf?.file.endsWith(".gguf",),).toBe(true,);
      } else {
        expect(model.gguf,).toBeUndefined();
      }
    }

    expect(BROWSER_MODEL_CATALOG.some((model,) => isWllamaEngine(model.engine,)),).toBe(true,);
  });
});

describe("browser model source mapping", () => {
  test("source selection defaults to HF and tolerates array/map/alias shapes", () => {
    expect(resolveSourceSelection(),).toEqual({ enabledSources: ["huggingface",], defaultSource: undefined, },);
    expect(resolveSourceSelection({ enabledSources: ["huggingface", "modelscope",], defaultSource: "modelscope", },),)
      .toEqual({
        enabledSources: ["huggingface", "modelscope",],
        defaultSource: "modelscope",
      },);

    expect(
      resolveSourceSelection({ enabledSources: { huggingface: false, modelscope: true, }, },),
    ).toEqual({ enabledSources: ["modelscope",], defaultSource: undefined, },);

    expect(resolveSourceSelection({ sources: { enabled: { modelscope: true, }, default: "modelscope", }, },),).toEqual({
      enabledSources: ["modelscope",],
      defaultSource: "modelscope",
    },);

    // Disabled default falls back to first enabled source rather than HF.
    expect(resolveSourceSelection({ enabledSources: ["modelscope",], defaultSource: "huggingface", },),).toEqual({
      enabledSources: ["modelscope",],
      defaultSource: undefined,
    },);
  });

  test("default manifest keeps current HF URLs byte-for-byte", () => {
    const manifest = buildLocalInferenceManifest();
    expect(manifest.models,).toEqual([...BROWSER_MODEL_CATALOG,],);
    for (const model of manifest.models) {
      for (const file of model.files) {
        expect(file.url.startsWith("https://huggingface.co/",),).toBe(true,);
      }

      if (model.gguf) {
        expect(model.gguf.url,).toBeUndefined();
      }
    }
  });

  test("alternate ModelScope URLs rewrite files and GGUF direct URLs", () => {
    const manifest = buildLocalInferenceManifest({
      enabledSources: { huggingface: false, modelscope: true, },
      defaultSource: "modelscope",
    },);

    expect(manifest.models.length,).toBe(BROWSER_MODEL_CATALOG.length,);
    for (const model of manifest.models) {
      expect(model.source,).toBe("modelscope",);
      for (const file of model.files) {
        expect(file.url,).toContain("modelscope.cn",);
        expect(file.source,).toBe("modelscope",);
      }

      if (model.gguf) {
        expect(model.gguf.url,).toContain("modelscope.cn",);
        expect(model.gguf.url,).toContain(model.gguf.file.replace("/", "%2F",),);
      }
    }
  });

  test("HF-disabled and non-browser-hosted sources hide unavailable entries", () => {
    for (const selection of [["openface",], ["huggingbay",],] as const) {
      const manifest = buildLocalInferenceManifest({ enabledSources: selection, },);
      expect(manifest.models,).toEqual([],);
      expect(manifest.eligibleTasks,).toEqual(["prompt-improve", "prompt-analyze",],);
    }

    const mixed = buildLocalInferenceManifest({
      enabledSources: ["huggingface", "modelscope",],
      defaultSource: "huggingbay", // advertised but no browser-hosted files
    },);

    expect(mixed.models.length,).toBe(BROWSER_MODEL_CATALOG.length,);
    for (const model of mixed.models) {
      expect(model.files.every((file,) => file.url.startsWith("https://huggingface.co/",)),).toBe(true,);
    }
  });
});
