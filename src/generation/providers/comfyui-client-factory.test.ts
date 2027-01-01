// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { VideoProviderConfig, } from "../../config/schema";
import { ComfyUIClient, } from "./comfyui";
import { createComfyUIClient, } from "./comfyui-client-factory";

const provider = (baseUrl: string, apiKey?: string,): VideoProviderConfig =>
  ({
    name: "test-comfy",
    baseUrl,
    apiFamily: "comfyui",
    workflow: "txt2video",
    timeout: 1234,
    generationTimeout: 5000,
    ...(apiKey ? { apiKey, } : {}),
  }) as VideoProviderConfig;

describe("createComfyUIClient", () => {
  test("builds a ComfyUIClient for a configured video provider", () => {
    const client = createComfyUIClient(provider("http://127.0.0.1:8188/", "secret",),);
    expect(client,).toBeInstanceOf(ComfyUIClient,);
    expect(client.baseUrl,).toBe("http://127.0.0.1:8188",);
  });

  test("rejects an invalid provider URL", () => {
    expect(() => createComfyUIClient(provider("not a url",),)).toThrow(
      "Invalid ComfyUI URL",
    );
  });
});
