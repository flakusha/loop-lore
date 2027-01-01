// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Config, ImageProviderConfig, } from "../../config/schema";
import {
  appendAutoStartProviders,
  AUTO_START_COMFYUI_LABEL,
  AUTO_START_COMFYUI_NAME,
  AUTO_START_SDCPP_LABEL,
  AUTO_START_SDCPP_NAME,
  autoStartComfyUIBaseUrl,
  autoStartProviderConfigs,
  autoStartSdCppBaseUrl,
  DEFAULT_SDCPP_PORT,
  isAutoStartProviderShadowed,
  normalizeProviderBaseUrl,
} from "./auto-start-providers";

/**
 * @param autoStart - generation.autoStart block for the test config
 * @returns a config carrying only the auto-start block
 */
function configWith(autoStart: unknown,): Config {
  return { generation: { autoStart, }, } as unknown as Config;
}

/**
 * @param overrides - provider fields to override
 * @returns a minimal explicit provider entry
 */
function provider(overrides: Partial<ImageProviderConfig>,): ImageProviderConfig {
  return {
    name: "explicit",
    label: "Explicit",
    baseUrl: "http://127.0.0.1:8188",
    apiFamily: "comfyui",
    purpose: "generate",
    defaults: { width: 512, height: 512, steps: 20, cfgScale: 7, sampler: "euler", },
    timeout: 30_000,
    generationTimeout: 120_000,
    ...overrides,
  };
}

describe("auto-start image provider candidates", () => {
  test("disabled or absent autoStart blocks add no candidates", () => {
    expect(autoStartProviderConfigs(configWith(undefined,),),).toEqual([],);
    expect(
      autoStartProviderConfigs(
        configWith({
          comfyui: { enabled: false, binary: "python", args: [], },
          sdCpp: { enabled: false, port: 9010, modelType: "checkpoint", modelPath: "/m", },
        },),
      ),
    ).toEqual([],);
  });

  test("comfyui auto-start materializes a comfyui provider with default and explicit baseUrl", () => {
    const defaultUrl = autoStartComfyUIBaseUrl(
      configWith({ comfyui: { enabled: true, binary: "python", args: ["main.py",], }, },),
    );

    expect(defaultUrl,).toBe("http://127.0.0.1:8188",);

    const customUrl = autoStartComfyUIBaseUrl(
      configWith({
        comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:9777", },
      },),
    );

    expect(customUrl,).toBe("http://127.0.0.1:9777",);

    const candidates = autoStartProviderConfigs(
      configWith({
        comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:9777", },
      },),
    );

    expect(candidates,).toHaveLength(1,);
    expect(candidates[0],).toMatchObject({
      name: AUTO_START_COMFYUI_NAME,
      label: AUTO_START_COMFYUI_LABEL,
      baseUrl: "http://127.0.0.1:9777",
      apiFamily: "comfyui",
      purpose: "both",
      timeout: 30_000,
      generationTimeout: 120_000,
    },);

    expect(candidates[0]!.apiKey,).toBeUndefined();
  });

  test("sd.cpp auto-start materializes an sdcpp provider with default port 9010", () => {
    expect(
      autoStartSdCppBaseUrl(
        configWith({ sdCpp: { enabled: true, modelType: "checkpoint", modelPath: "/m", port: undefined, }, },),
      ),
    ).toBe(`http://127.0.0.1:${String(DEFAULT_SDCPP_PORT,)}`,);

    const candidates = autoStartProviderConfigs(
      configWith({ sdCpp: { enabled: true, port: 9123, modelType: "checkpoint", modelPath: "/m", }, },),
    );

    expect(candidates,).toHaveLength(1,);
    expect(candidates[0],).toMatchObject({
      name: AUTO_START_SDCPP_NAME,
      label: AUTO_START_SDCPP_LABEL,
      baseUrl: "http://127.0.0.1:9123",
      apiFamily: "sdcpp",
      purpose: "both",
    },);

    expect(candidates[0]!.apiKey,).toBeUndefined();
  });

  test("appends enabled auto-start candidates after explicit providers", () => {
    const merged = appendAutoStartProviders(
      [provider({},),],
      configWith({
        comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:9777", },
        sdCpp: { enabled: true, port: 9123, modelType: "checkpoint", modelPath: "/m", },
      },),
    );

    expect(merged.map((p,) => p.name),).toEqual([
      "explicit",
      AUTO_START_COMFYUI_NAME,
      AUTO_START_SDCPP_NAME,
    ],);
  });

  test("normalizes trailing slashes and skips same-URL or same-name candidates", () => {
    expect(normalizeProviderBaseUrl("http://127.0.0.1:8188///",),).toBe("http://127.0.0.1:8188",);

    const shadowedByUrl = appendAutoStartProviders(
      [provider({ baseUrl: "http://127.0.0.1:8188/", },),],
      configWith({ comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:8188", }, },),
    );

    expect(shadowedByUrl.map((p,) => p.name),).toEqual(["explicit",],);

    const shadowedByName = appendAutoStartProviders(
      [provider({ name: AUTO_START_COMFYUI_NAME, baseUrl: "http://127.0.0.1:9999", },),],
      configWith({ comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:8188", }, },),
    );

    expect(shadowedByName.map((p,) => p.name),).toEqual([AUTO_START_COMFYUI_NAME,],);
  });

  test("isAutoStartProviderShadowed matches name or normalized URL", () => {
    const candidate = { name: AUTO_START_COMFYUI_NAME, baseUrl: "http://127.0.0.1:8188", };
    expect(isAutoStartProviderShadowed([], candidate,),).toBe(false,);
    expect(
      isAutoStartProviderShadowed([{ name: "a", baseUrl: "http://127.0.0.1:8188/", },], candidate,),
    ).toBe(true,);

    expect(
      isAutoStartProviderShadowed([{ name: AUTO_START_COMFYUI_NAME, baseUrl: "http://127.0.0.1:1", },], candidate,),
    ).toBe(true,);
  });
});
