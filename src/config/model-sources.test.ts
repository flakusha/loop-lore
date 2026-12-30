// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Resolution of `generation.localModels.sources` enable/disable and default. */
import { describe, expect, test, } from "bun:test";
import {
  assertSourceEnabled,
  defaultModelSource,
  resolveEnabledSources,
  resolveModelSources,
} from "./model-sources";
import type { Config, } from "./schema";

/** @param sources - optional sources config @returns a minimal Config stub */
function configWith(sources?: Config["generation"]["localModels"],): Config {
  return { generation: { localModels: sources, }, } as Config;
}

describe("model source resolution", () => {
  test("absent config keeps huggingface enabled and all others disabled", () => {
    const config = configWith();
    expect(resolveEnabledSources(config,),).toEqual(["huggingface",],);
    expect(defaultModelSource(config,),).toBe("huggingface",);
    expect(resolveModelSources(config,),).toEqual({ enabled: ["huggingface",], default: "huggingface", },);
    expect(assertSourceEnabled(config, undefined,),).toBe("huggingface",);
    expect(assertSourceEnabled(config, "huggingface",),).toBe("huggingface",);
    expect(() => assertSourceEnabled(config, "modelscope",)).toThrow("disabled",);
    expect(() => assertSourceEnabled(config, "huggingbay",)).toThrow("disabled",);
    expect(() => assertSourceEnabled(config, "bogus",)).toThrow("unknown",);
  });

  test("huggingface: false disables HF and leaves no default", () => {
    const config = configWith({ sources: { huggingface: false, }, },);
    expect(resolveEnabledSources(config,),).toEqual([],);
    expect(defaultModelSource(config,),).toBeNull();
    expect(() => assertSourceEnabled(config, "huggingface",)).toThrow("disabled",);
    expect(() => assertSourceEnabled(config, undefined,)).toThrow("no model source is enabled",);
  });

  test("explicit toggles and default select non-HF sources", () => {
    const config = configWith({
      sources: {
        huggingface: { enabled: false, },
        modelscope: true,
        huggingbay: { enabled: true, },
        default: "modelscope",
      },
    },);

    expect(resolveModelSources(config,),).toEqual({
      enabled: ["modelscope", "huggingbay",],
      default: "modelscope",
    },);

    expect(assertSourceEnabled(config, undefined,),).toBe("modelscope",);
    expect(assertSourceEnabled(config, "huggingbay",),).toBe("huggingbay",);
    expect(() => assertSourceEnabled(config, "huggingface",)).toThrow("disabled",);
  });

  test("a configured default that is disabled or unknown fails closed", () => {
    const disabled = configWith({ sources: { huggingface: false, default: "huggingface", }, },);
    expect(resolveModelSources(disabled,),).toEqual({ enabled: [], default: null, },);
    const unknown = configWith({ sources: { default: "bogus" as never, }, },);
    expect(resolveModelSources(unknown,),).toEqual({ enabled: ["huggingface",], default: null, },);
    expect(() => assertSourceEnabled(unknown, undefined,)).toThrow("no model source is enabled",);
  });
});
