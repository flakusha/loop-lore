// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** JSON-schema metadata exports for the auto-start sub-configs. */
import { describe, expect, test, } from "bun:test";
import { comfyuiMeta, } from "./comfy";
import { honkboxMeta, } from "./honkbox";
import { llamaSwapMeta, } from "./llama-swap";

describe("auto-start config meta", () => {
  test("comfyuiMeta is an object schema with required launch keys", () => {
    expect(comfyuiMeta.type,).toBe("object",);
    expect(comfyuiMeta.required,).toEqual(["enabled", "binary", "args",],);
    expect(comfyuiMeta.properties.enabled.type,).toBe("boolean",);
    expect(comfyuiMeta.properties.args.type,).toBe("array",);
  });

  test("honkboxMeta is an object schema requiring only enabled", () => {
    expect(honkboxMeta.type,).toBe("object",);
    expect(honkboxMeta.required,).toEqual(["enabled",],);
    expect(honkboxMeta.properties.port.type,).toBe("integer",);
  });

  test("llamaSwapMeta requires enabled and configPath", () => {
    expect(llamaSwapMeta.type,).toBe("object",);
    expect(llamaSwapMeta.required,).toEqual(["enabled", "configPath",],);
    expect(llamaSwapMeta.properties.listenPort.type,).toBe("integer",);
  });
});
